package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Crashmere/Folio/internal/server"
	"github.com/Crashmere/Folio/internal/store"
	"github.com/Crashmere/Folio/web"
)

var version = "0.1.0"

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func main() {
	log.SetFlags(log.LstdFlags | log.LUTC)
	if err := run(); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

func run() error {
	if len(os.Args) < 2 {
		return fmt.Errorf("usage: folio serve [--addr ADDRESS] [--data DIRECTORY] [--prefix /folio/] | folio check --data DIRECTORY")
	}
	command := os.Args[1]
	flags := flag.NewFlagSet(command, flag.ContinueOnError)
	data := flags.String("data", env("FOLIO_DATA_DIR", "./data"), "Application-owned data directory")
	addr := flags.String("addr", env("FOLIO_ADDR", "127.0.0.1:18090"), "HTTP listen address")
	prefix := flags.String("prefix", env("FOLIO_PREFIX", "/folio/"), "Application URL prefix")
	full := flags.Bool("full", false, "Run full-database PRAGMA quick_check including large FTS5 shadow tables")
	if err := flags.Parse(os.Args[2:]); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected positional arguments")
	}

	if command == "check" {
		timeout := 55 * time.Second
		if *full {
			timeout = 15 * time.Minute
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		result, err := store.Check(ctx, *data, *full)
		if err != nil {
			return err
		}
		result["version"] = version
		return json.NewEncoder(os.Stdout).Encode(result)
	}
	if command != "serve" {
		return fmt.Errorf("unknown command: %s", command)
	}

	canonical, err := server.NormalizePrefix(*prefix)
	if err != nil {
		return err
	}
	st, err := store.Open(*data, canonical)
	if err != nil {
		return err
	}
	defer st.Close()

	assets, err := fs.Sub(web.Files, "dist")
	if err != nil {
		return err
	}
	origins := []string{}
	for _, origin := range strings.Split(os.Getenv("FOLIO_ORIGINS"), ",") {
		if origin = strings.TrimSpace(origin); origin != "" {
			origins = append(origins, origin)
		}
	}

	handler, err := server.NewHandler(st, server.Config{
		Prefix:  canonical,
		Origins: origins,
		Version: version,
		Assets:  assets,
	})
	if err != nil {
		return err
	}

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       75 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errCh := make(chan error, 1)
	go func() { errCh <- httpServer.ListenAndServe() }()
	log.Printf("Folio %s listening at %s%s", version, *addr, canonical)

	select {
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdownCtx); err != nil {
			httpServer.Close()
			return err
		}
		return nil
	}
}
