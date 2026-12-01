// Package kube is the few read-only calls the board makes to the Kubernetes
// API, using the pod's ServiceAccount.
package kube

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

const saDir = "/var/run/secrets/kubernetes.io/serviceaccount"

// Getter fetches one API path into v. Tests substitute a fake.
type Getter interface {
	Get(ctx context.Context, path string, v any) error
}

// Client talks to the API server. The token is re-read on each call, because
// projected ServiceAccount tokens rotate.
type Client struct {
	base      string
	tokenFile string
	http      *http.Client
}

// InCluster builds a client from the standard in-cluster environment.
func InCluster() (*Client, error) {
	host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT")
	if host == "" {
		return nil, errors.New("not running in a cluster")
	}
	if port == "" {
		port = "443"
	}
	ca, err := os.ReadFile(saDir + "/ca.crt")
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return nil, errors.New("no CA certificates in ca.crt")
	}
	return New("https://"+host+":"+port, saDir+"/token", &http.Client{
		Timeout:   6 * time.Second,
		Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}},
	}), nil
}

func New(base, tokenFile string, hc *http.Client) *Client {
	return &Client{base: base, tokenFile: tokenFile, http: hc}
}

func (c *Client) Get(ctx context.Context, path string, v any) error {
	token, err := os.ReadFile(c.tokenFile)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+string(trimSpace(token)))
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("GET %s: %s", path, resp.Status)
	}
	// A busy cluster's pod list is a few MB at most.
	return json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(v)
}

func trimSpace(b []byte) []byte {
	for len(b) > 0 && (b[len(b)-1] == '\n' || b[len(b)-1] == ' ' || b[len(b)-1] == '\r') {
		b = b[:len(b)-1]
	}
	return b
}

// The parts of the API objects the board reads.

type Meta struct {
	Name              string            `json:"name"`
	Namespace         string            `json:"namespace"`
	Labels            map[string]string `json:"labels"`
	DeletionTimestamp *time.Time        `json:"deletionTimestamp"`
}

type DeploymentList struct {
	Items []struct {
		Metadata Meta `json:"metadata"`
		Spec     struct {
			Replicas *int `json:"replicas"`
			Selector struct {
				MatchLabels map[string]string `json:"matchLabels"`
			} `json:"selector"`
		} `json:"spec"`
		Status struct {
			ReadyReplicas int `json:"readyReplicas"`
		} `json:"status"`
	} `json:"items"`
}

type PodList struct {
	Items []struct {
		Metadata Meta `json:"metadata"`
		Status   struct {
			ContainerStatuses []struct {
				RestartCount int `json:"restartCount"`
				State        struct {
					Running *struct {
						StartedAt time.Time `json:"startedAt"`
					} `json:"running"`
				} `json:"state"`
			} `json:"containerStatuses"`
		} `json:"status"`
	} `json:"items"`
}

type PVCList struct {
	Items []struct {
		Metadata Meta `json:"metadata"`
		Spec     struct {
			VolumeName string `json:"volumeName"`
			Resources  struct {
				Requests map[string]string `json:"requests"`
			} `json:"resources"`
		} `json:"spec"`
		Status struct {
			Phase    string            `json:"phase"`
			Capacity map[string]string `json:"capacity"`
		} `json:"status"`
	} `json:"items"`
}
