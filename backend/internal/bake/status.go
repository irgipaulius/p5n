package bake

import "sync"

// Prog is the bake the map's status bar reads.
var Prog job

type job struct {
	mu       sync.Mutex
	status   string
	phase    string
	progress int
	err      string
	version  int64
	places   int
	bytes    int
}

// Begin marks a bake running. False when one is already running.
func (j *job) Begin() bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.status == "running" {
		return false
	}
	j.status = "running"
	j.phase = "export"
	j.progress = 5
	j.err = ""
	return true
}

func (j *job) Update(phase string, pct int) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.phase = phase
	j.progress = pct
}

func (j *job) Done(version int64, places, nbytes int) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.status = "idle"
	j.phase = ""
	j.progress = 100
	j.err = ""
	j.version = version
	j.places = places
	j.bytes = nbytes
}

func (j *job) Fail(err error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.status = "error"
	j.phase = ""
	j.progress = 0
	if err != nil {
		j.err = err.Error()
	}
}

// Manifest is the tile_manifest object the map UI already understands.
func (j *job) Manifest() map[string]any {
	j.mu.Lock()
	defer j.mu.Unlock()
	status := j.status
	if status == "" {
		status = "idle"
	}
	var err any
	if j.err != "" {
		err = j.err
	}
	return map[string]any{
		"bake_status":   status,
		"bake_progress": j.progress,
		"bake_total":    100,
		"bake_phase":    j.phase,
		"bake_error":    err,
		"version":       j.version,
		"place_count":   j.places,
		"bytes":         j.bytes,
	}
}
