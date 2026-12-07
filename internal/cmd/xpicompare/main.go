// Command xpicompare checks the signed Firefox archive against the rebuild of
// the tag (docs/adr/0011): every entry except META-INF/ must be the rebuild's,
// byte for byte, with no entry missing or extra.
//
//	go run ./internal/cmd/xpicompare -signed dist/frostmarks-firefox.xpi -build build/extension/firefox
package main

import (
	"archive/zip"
	"bytes"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const signatureDir = "META-INF/"

func main() {
	signed := flag.String("signed", "", "the signed .xpi Mozilla returned")
	build := flag.String("build", "", "the rebuilt Firefox build's directory")
	flag.Parse()
	if *signed == "" || *build == "" {
		fmt.Fprintf(os.Stderr, "%s: -signed FILE and -build DIR are required\n", os.Args[0])
		os.Exit(2)
	}
	if err := run(*signed, *build, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "xpicompare: %v\n", err)
		os.Exit(1)
	}
}

func run(signedPath, buildDir string, stdout io.Writer) error {
	signed, err := signedEntries(signedPath)
	if err != nil {
		return err
	}
	rebuilt, err := buildEntries(buildDir)
	if err != nil {
		return err
	}
	for name, want := range rebuilt {
		got, ok := signed[name]
		switch {
		case !ok:
			return fmt.Errorf("%q is missing from the signed archive", name)
		case !bytes.Equal(got, want):
			return fmt.Errorf("%q differs from the rebuild", name)
		}
	}
	for name := range signed {
		if _, ok := rebuilt[name]; !ok {
			return fmt.Errorf("%q is in the signed archive and not in the rebuild", name)
		}
	}
	fmt.Fprintf(stdout, "xpicompare: %d entries match, %s ignored\n", len(signed), signatureDir)
	return nil
}

func signedEntries(path string) (map[string][]byte, error) {
	archive, err := zip.OpenReader(path)
	if err != nil {
		return nil, fmt.Errorf("open %s: %w", path, err)
	}
	defer archive.Close()
	out := map[string][]byte{}
	for _, entry := range archive.File {
		if strings.HasPrefix(entry.Name, signatureDir) {
			continue
		}
		if entry.FileInfo().IsDir() {
			return nil, fmt.Errorf("%s holds the directory entry %q", path, entry.Name)
		}
		if _, seen := out[entry.Name]; seen {
			return nil, fmt.Errorf("%s holds %q twice", path, entry.Name)
		}
		handle, err := entry.Open()
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", entry.Name, err)
		}
		body, err := io.ReadAll(handle)
		handle.Close()
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", entry.Name, err)
		}
		out[entry.Name] = body
	}
	return out, nil
}

func buildEntries(dir string) (map[string][]byte, error) {
	out := map[string][]byte{}
	err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		relative, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("%s is not a regular file", relative)
		}
		body, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		out[filepath.ToSlash(relative)] = body
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", dir, err)
	}
	return out, nil
}
