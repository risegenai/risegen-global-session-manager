package handlers

import (
	"testing"
	"time"
)

// awaitDaemonRegistered blocks until the router has applied the daemon's
// registration frame. WriteJSON returning only proves the bytes reached the
// socket: the store runs in the server's daemon goroutine, so an attach dialed
// immediately afterwards can still resolve no owner and get 404.
// Counter: daemon-registered = 1 observed within the deadline.
func awaitDaemonRegistered(t *testing.T, r *Router, machineID string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		r.liveMu.Lock()
		_, ok := r.liveDaemons[machineID]
		r.liveMu.Unlock()
		if ok {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("daemon %s not registered within 5s", machineID)
		}
		time.Sleep(time.Millisecond)
	}
}
