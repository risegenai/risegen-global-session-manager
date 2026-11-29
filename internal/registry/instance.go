package registry

import (
	"fmt"
	"regexp"
	"strings"
	"sync"
)
type Health string

const (
	HealthOffline   Health = "offline"
	HealthListening Health = "listening"
	HealthHealthy   Health = "healthy"
)

type Workspace struct {
	WorkspaceID string `json:"workspace_id"`
	Path        string `json:"path"`
	Name        string `json:"name"`
	Trusted     bool   `json:"trusted"`
	Role        string `json:"role"`
}

type Session struct {
	SessionID   string `json:"session_id"`
	WorkspaceID string `json:"workspace_id"`
	Title       string `json:"title"`
	State       string `json:"state"`
}

// Limits are the per-instance caps (FR-014). Stored here; enforced by the relay.
type Limits struct {
	SessionsPerWorkspace int `json:"sessions_per_workspace"`
	TotalSessions        int `json:"total_sessions"`
	QueuedPrompts        int `json:"queued_prompts"`
}

func defaultLimits() Limits {
	return Limits{SessionsPerWorkspace: 8, TotalSessions: 32, QueuedPrompts: 16}
}

type Instance struct {
	Name       string      `json:"name"`
	InstanceID string      `json:"instance_id"`
	MachineID  string      `json:"machine_id"`
	AccountID  string      `json:"account_id"`
	Health     Health      `json:"health"`
	Limits     Limits      `json:"limits"`
	Workspaces []Workspace `json:"workspaces"`
	Sessions   []Session   `json:"sessions"`
}

var nameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)

type Registry struct {
	mu        sync.Mutex
	instances map[string]*Instance
}

func NewRegistry() *Registry {
	return &Registry{instances: make(map[string]*Instance)}
}

func (r *Registry) Register(machineID, accountID, name string) (*Instance, error) {
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("registry: invalid instance name %q", name)
	}
	if !strings.HasPrefix(machineID, "m-") || accountID == "" {
		return nil, fmt.Errorf("registry: invalid machine_id %q or empty account_id", machineID)
	}
	id := machineID + "/" + name
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.instances[id]; exists {
		return nil, fmt.Errorf("registry: duplicate instance_id %q", id)
	}
	inst := &Instance{
		Name:       name,
		InstanceID: id,
		MachineID:  machineID,
		AccountID:  accountID,
		Health:     HealthListening,
		Limits:     defaultLimits(),
		Workspaces: []Workspace{},
		Sessions:   []Session{},
	}
	r.instances[id] = inst
	return inst, nil
}

func (r *Registry) SetHealth(instanceID string, h Health) error {
	switch h {
	case HealthOffline, HealthListening, HealthHealthy:
	default:
		return fmt.Errorf("registry: unknown health %q", h)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	inst, ok := r.instances[instanceID]
	if !ok {
		return fmt.Errorf("registry: unknown instance_id %q", instanceID)
	}
	inst.Health = h
	return nil
}

func (r *Registry) Get(instanceID string) (*Instance, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	inst, ok := r.instances[instanceID]
	return inst, ok
}
