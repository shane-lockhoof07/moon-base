// moon-base-api: the status API behind the Moon Base board.
//
//	moon-base-api            serve /api/status and /api/ingest on :8080
//
// Environment:
//
//	CONFIG_FILE    JSON settings (host name, drives, thresholds); see config.Default
//	INGEST_TOKEN   bearer token the host collector sends; empty disables ingest
//	DEMO           "1" serves generated data: no cluster, no collector
//	ADDR           listen address (default :8080)
//	CACHE_SECONDS  how long a built status document is reused (default 5)
//	AI_SUMMARY_URL an AI job hub's summary, drawn as visiting aliens (optional),
//	               e.g. http://api.model-hub.svc.cluster.local:8080/api/summary
//	AI_TOKEN       a read-only (viewer) token for it
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"moon-base/internal/ai"
	"moon-base/internal/config"
	"moon-base/internal/demo"
	"moon-base/internal/kube"
	"moon-base/internal/server"
	"moon-base/internal/snapshot"
	"moon-base/internal/status"
)

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	if err := run(log); err != nil {
		log.Error("exiting", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	cfg, err := config.Load(os.Getenv("CONFIG_FILE"))
	if err != nil {
		return err
	}
	cacheSec, err := strconv.ParseFloat(env("CACHE_SECONDS", "5"), 64)
	if err != nil || cacheSec < 0 {
		return errors.New("CACHE_SECONDS: a non-negative number")
	}

	srv := &server.Server{
		CacheFor: time.Duration(cacheSec * float64(time.Second)),
		Log:      log,
	}
	if os.Getenv("DEMO") == "1" {
		name := "" // demo.Source picks a neutral name unless one is configured
		if os.Getenv("CONFIG_FILE") != "" {
			name = cfg.HostName
		}
		srv.Source = demo.Source{HostName: name}
		log.Info("demo mode: generated data, ingest off")
	} else {
		token := os.Getenv("INGEST_TOKEN")
		if token != "" && len(token) < 32 {
			return errors.New("INGEST_TOKEN: at least 32 characters")
		}
		b := &status.Builder{Cfg: cfg, Snap: &snapshot.Store{}, Log: log.Warn}
		if u, t := os.Getenv("AI_SUMMARY_URL"), os.Getenv("AI_TOKEN"); u != "" && t != "" {
			b.AI = ai.New(u, t)
			log.Info("AI agents on", "summary", u)
		}
		if kc, err := kube.InCluster(); err == nil {
			b.Kube = kc
		} else {
			log.Warn("no Kubernetes API; showing host data only", "err", err)
		}
		if token == "" {
			log.Warn("INGEST_TOKEN unset: ingest is off, so there is no host data")
		}
		srv.Source, srv.Snap, srv.IngestToken = b, b.Snap, token
	}

	hs := &http.Server{
		Addr:              env("ADDR", ":8080"),
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      20 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shut, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		hs.Shutdown(shut)
	}()
	log.Info("listening", "addr", hs.Addr, "host", cfg.HostName, "drives", len(cfg.Drives))
	if err := hs.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
