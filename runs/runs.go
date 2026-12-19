// Package runs keeps the history of plugin stops in the plugin data
// directory, so it lasts across restarts of CLIProxyAPI.
//
// Each running plugin holds an exclusive file lock on its own <id>.lock file. A
// later plugin that can take that lock knows that the run ended without a
// shutdown, for example after a kill or a crash, and records it from the run's
// last checkpoint. Several CLIProxyAPI processes can share one data directory:
// a run whose lock is held is still alive and stays.
//
// Each run can also save its own data in <id>.data, such as its trends. The
// next run takes the data of the run that ended last, so the data goes on
// across restarts.
package runs

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gofrs/flock"
)

// KeptStops is the number of stops that the history keeps.
const KeptStops = 20

const (
	stateFile  = "runs.json"
	stateLock  = "runs.lock"
	dataSuffix = ".data"
)

// Stop is one end of a plugin run.
type Stop struct {
	StartedAt time.Time `json:"started_at"`
	// StoppedAt is the time of the shutdown. For a run that ended without a
	// shutdown, it is the time of its last checkpoint: the run ended later.
	StoppedAt time.Time `json:"stopped_at"`
	Clean     bool      `json:"clean"`
	// RequestsCut counts requests that the stop ended. For a run without a
	// shutdown, it is the count of open requests at the last checkpoint.
	RequestsCut            int `json:"requests_cut"`
	RequestsCutWithSecrets int `json:"requests_cut_with_secrets"`
}

type running struct {
	ID                  string    `json:"id"`
	StartedAt           time.Time `json:"started_at"`
	CheckpointAt        time.Time `json:"checkpoint_at"`
	InFlight            int       `json:"in_flight"`
	InFlightWithSecrets int       `json:"in_flight_with_secrets"`
}

type state struct {
	Version int       `json:"version"`
	Running []running `json:"running"`
	Stops   []Stop    `json:"stops"`
}

// Store records the current run. It is safe for concurrent use.
type Store struct {
	dir      string
	id       string
	started  time.Time
	now      func() time.Time
	liveness *flock.Flock

	mu         sync.Mutex
	checkpoint [2]int
	closed     bool

	// previous is the data of the run that ended last, and previousPath its
	// file. The first Save removes that file: this run's data holds it now.
	previous     []byte
	previousPath string
	// reaped are the stops without a shutdown that Open recorded.
	reaped []Stop
}

// Open starts the record of a run in dir. It records earlier runs that ended
// without a shutdown as unclean stops.
func Open(dir string, now func() time.Time) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	store := &Store{dir: dir, id: hex.EncodeToString(raw), started: now(), now: now}
	liveness := flock.New(store.livenessPath(store.id), flock.SetPermissions(0o600))
	locked, err := liveness.TryLock()
	if err == nil && !locked {
		err = errors.New("another run holds the lock")
	}
	if err != nil {
		liveness.Close()
		return nil, fmt.Errorf("lock %s: %w", liveness.Path(), err)
	}
	store.liveness = liveness
	err = store.update(func(current *state) {
		store.reap(current)
		current.Running = append(current.Running, running{ID: store.id, StartedAt: store.started, CheckpointAt: store.started})
		store.adoptData(current)
	})
	if err != nil {
		store.release()
		return nil, err
	}
	return store, nil
}

func (s *Store) livenessPath(id string) string {
	return filepath.Join(s.dir, id+".lock")
}

// reap moves runs whose liveness lock is free to the stops.
func (s *Store) reap(current *state) {
	alive := current.Running[:0]
	for _, run := range current.Running {
		if run.ID == s.id || s.isAlive(run.ID) {
			alive = append(alive, run)
			continue
		}
		stop := Stop{
			StartedAt:              run.StartedAt,
			StoppedAt:              run.CheckpointAt,
			RequestsCut:            run.InFlight,
			RequestsCutWithSecrets: run.InFlightWithSecrets,
		}
		current.Stops = append(current.Stops, stop)
		s.reaped = append(s.reaped, stop)
		os.Remove(s.livenessPath(run.ID))
	}
	current.Running = alive
}

// adoptData reads the data of the run that ended last, and removes the data
// of older ended runs. The caller holds the state lock, so two runs that
// start at once do not remove the file that the other reads.
func (s *Store) adoptData(current *state) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	live := map[string]bool{}
	for _, run := range current.Running {
		live[run.ID] = true
	}
	var newest string
	var newestTime time.Time
	var ended []string
	for _, entry := range entries {
		id, ok := strings.CutSuffix(entry.Name(), dataSuffix)
		if !ok || live[id] {
			continue
		}
		path := filepath.Join(s.dir, entry.Name())
		ended = append(ended, path)
		if info, err := entry.Info(); err == nil && (newest == "" || info.ModTime().After(newestTime)) {
			newest, newestTime = path, info.ModTime()
		}
	}
	for _, path := range ended {
		if path != newest {
			os.Remove(path)
		}
	}
	if newest == "" {
		return
	}
	if raw, err := os.ReadFile(newest); err == nil {
		s.previous, s.previousPath = raw, newest
	}
}

// Reaped returns the runs that ended without a shutdown, as Open recorded
// them.
func (s *Store) Reaped() []Stop {
	return slices.Clone(s.reaped)
}

// Previous returns the data that the run that ended last saved, or nil.
func (s *Store) Previous() []byte {
	return s.previous
}

// Save replaces the data of this run.
func (s *Store) Save(raw []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	if err := writeAtomic(s.dir, s.id+dataSuffix, raw); err != nil {
		return err
	}
	if s.previousPath != "" {
		os.Remove(s.previousPath)
		s.previousPath = ""
	}
	return nil
}

func (s *Store) isAlive(id string) bool {
	// Without O_CREATE, a run whose lock file is gone counts as ended.
	liveness := flock.New(s.livenessPath(id), flock.SetFlag(os.O_RDWR))
	defer liveness.Close()
	locked, err := liveness.TryLock()
	return err == nil && !locked
}

// Checkpoint saves the open requests of the run, so an unclean stop can tell
// how many requests it cut. It writes only when the counts changed.
func (s *Store) Checkpoint(inFlight, withSecrets int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	counts := [2]int{inFlight, withSecrets}
	if s.closed || counts == s.checkpoint {
		return nil
	}
	err := s.update(func(current *state) {
		for index := range current.Running {
			if current.Running[index].ID == s.id {
				current.Running[index].CheckpointAt = s.now()
				current.Running[index].InFlight = inFlight
				current.Running[index].InFlightWithSecrets = withSecrets
			}
		}
	})
	if err == nil {
		s.checkpoint = counts
	}
	return err
}

// Close records a clean stop that cut the given requests.
func (s *Store) Close(cut, cutWithSecrets int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	s.closed = true
	defer s.release()
	return s.update(func(current *state) {
		kept := current.Running[:0]
		for _, run := range current.Running {
			if run.ID != s.id {
				kept = append(kept, run)
			}
		}
		current.Running = kept
		current.Stops = append(current.Stops, Stop{
			StartedAt:              s.started,
			StoppedAt:              s.now(),
			Clean:                  true,
			RequestsCut:            cut,
			RequestsCutWithSecrets: cutWithSecrets,
		})
	})
}

func (s *Store) release() {
	// Windows cannot remove a file that is open, so close it first.
	s.liveness.Close()
	os.Remove(s.liveness.Path())
}

// Stops returns the recorded stops, newest first.
func (s *Store) Stops() ([]Stop, error) {
	var stops []Stop
	err := s.locked(func() error {
		current, err := s.read()
		stops = current.Stops
		return err
	})
	return stops, err
}

func (s *Store) update(change func(*state)) error {
	return s.locked(func() error {
		current, err := s.read()
		if err != nil {
			return err
		}
		change(&current)
		// Newest first, at most KeptStops.
		slices.SortStableFunc(current.Stops, func(left, right Stop) int { return right.StoppedAt.Compare(left.StoppedAt) })
		if len(current.Stops) > KeptStops {
			current.Stops = current.Stops[:KeptStops]
		}
		return s.write(current)
	})
}

// locked runs work while it holds the lock of the state file, so processes
// that share the directory do not lose each other's changes.
func (s *Store) locked(work func() error) error {
	lock := flock.New(filepath.Join(s.dir, stateLock), flock.SetPermissions(0o600))
	if err := lock.Lock(); err != nil {
		return err
	}
	defer lock.Close()
	return work()
}

func (s *Store) read() (state, error) {
	raw, err := os.ReadFile(filepath.Join(s.dir, stateFile))
	if errors.Is(err, fs.ErrNotExist) {
		return state{Version: 1}, nil
	}
	if err != nil {
		return state{}, err
	}
	var current state
	if err := json.Unmarshal(raw, &current); err != nil || current.Version != 1 {
		// The history is for display only. A file that cannot be read is put
		// aside, so the history starts again instead of failing every write.
		os.Rename(filepath.Join(s.dir, stateFile), filepath.Join(s.dir, stateFile+".unreadable"))
		return state{Version: 1}, nil
	}
	return current, nil
}

func (s *Store) write(current state) error {
	raw, err := json.Marshal(current)
	if err != nil {
		return err
	}
	return writeAtomic(s.dir, stateFile, raw)
}

// writeAtomic replaces dir/name with raw, so a reader never sees half a file.
func writeAtomic(dir, name string, raw []byte) error {
	temporary, err := os.CreateTemp(dir, ".runs-*")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())
	if _, err := temporary.Write(raw); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Sync(); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	return os.Rename(temporary.Name(), filepath.Join(dir, name))
}
