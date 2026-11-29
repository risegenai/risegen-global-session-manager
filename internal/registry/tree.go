package registry

import (
	"fmt"
	"sort"
)

// MachineNode rolls up one machine's instances for the account tree (FR-013).
type MachineNode struct {
	MachineID string      `json:"machine_id"`
	Instances []*Instance `json:"instances"`
}

// AddWorkspace attaches a workspace to an instance (tree population).
func (r *Registry) AddWorkspace(instanceID string, w Workspace) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	inst, ok := r.instances[instanceID]
	if !ok {
		return fmt.Errorf("registry: unknown instance_id %q", instanceID)
	}
	if w.WorkspaceID == "" {
		return fmt.Errorf("registry: empty workspace_id")
	}
	for _, existing := range inst.Workspaces {
		if existing.WorkspaceID == w.WorkspaceID {
			return fmt.Errorf("registry: duplicate workspace_id %q", w.WorkspaceID)
		}
	}
	inst.Workspaces = append(inst.Workspaces, w)
	return nil
}

// AddSession attaches a session to an instance and its workspace (tree population).
func (r *Registry) AddSession(instanceID string, s Session) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	inst, ok := r.instances[instanceID]
	if !ok {
		return fmt.Errorf("registry: unknown instance_id %q", instanceID)
	}
	if s.SessionID == "" {
		return fmt.Errorf("registry: empty session_id")
	}
	found := false
	for _, w := range inst.Workspaces {
		if w.WorkspaceID == s.WorkspaceID {
			found = true
			break
		}
	}
	if !found {
		return fmt.Errorf("registry: session %q references unknown workspace %q", s.SessionID, s.WorkspaceID)
	}
	for _, existing := range inst.Sessions {
		if existing.SessionID == s.SessionID {
			return fmt.Errorf("registry: duplicate session_id %q", s.SessionID)
		}
	}
	inst.Sessions = append(inst.Sessions, s)
	return nil
}

// TreeResponse is the _gen/tree endpoint payload (gen-methods F):
// machine→instance→workspace→session rollup for one account.
type TreeResponse struct {
	Machines []MachineNode `json:"machines"`
}

// TreeEndpoint returns the account tree in endpoint shape (FR-013, FR-008).
func (r *Registry) TreeEndpoint(accountID string) TreeResponse {
	return TreeResponse{Machines: r.Tree(accountID)}
}

// Tree rolls up machine→instance→workspace→session for one account.
// Account isolation (FR-008): only instances whose AccountID matches appear.
func (r *Registry) Tree(accountID string) []MachineNode {
	r.mu.Lock()
	defer r.mu.Unlock()
	byMachine := make(map[string]*MachineNode)
	var order []string
	for _, inst := range r.instances {
		if inst.AccountID != accountID {
			continue
		}
		node, ok := byMachine[inst.MachineID]
		if !ok {
			node = &MachineNode{MachineID: inst.MachineID}
			byMachine[inst.MachineID] = node
			order = append(order, inst.MachineID)
		}
		node.Instances = append(node.Instances, inst)
	}
	sort.Strings(order)
	out := make([]MachineNode, 0, len(order))
	for _, m := range order {
		node := byMachine[m]
		sort.Slice(node.Instances, func(i, j int) bool {
			return node.Instances[i].InstanceID < node.Instances[j].InstanceID
		})
		out = append(out, *node)
	}
	return out
}
