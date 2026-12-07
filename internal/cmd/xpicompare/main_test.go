package main

import (
	"archive/zip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func writeBuild(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, body := range files {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func writeSigned(t *testing.T, path string, files map[string]string) {
	t.Helper()
	handle, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	archive := zip.NewWriter(handle)
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		entry, err := archive.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(files[name])); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := handle.Close(); err != nil {
		t.Fatal(err)
	}
}

func signedPlus(extra map[string]string) map[string]string {
	out := map[string]string{}
	for name, body := range rebuild {
		out[name] = body
	}
	for name, body := range extra {
		out[name] = body
	}
	return out
}

var rebuild = map[string]string{
	"manifest.json":  "{\"version\":\"0.3.0\"}\n",
	"background.js":  "console.log(1);\n",
	"popup/popup.js": "console.log(2);\n",
}

func checkCase(t *testing.T, signed map[string]string) error {
	t.Helper()
	dir := t.TempDir()
	writeBuild(t, filepath.Join(dir, "build"), rebuild)
	path := filepath.Join(dir, "signed.xpi")
	writeSigned(t, path, signed)
	return run(path, filepath.Join(dir, "build"), &strings.Builder{})
}

// TestXPICompareIgnoresOnlyMetaInf checks that the signature's own entries
// differ without a failure, and that only the META-INF/ prefix is ignored.
func TestXPICompareIgnoresOnlyMetaInf(t *testing.T) {
	if err := checkCase(t, signedPlus(map[string]string{"META-INF/manifest.mf": "signature\n", "META-INF/mozilla.rsa": "signature bytes\n"})); err != nil {
		t.Fatalf("the signature's entries are refused: %v", err)
	}
	if err := checkCase(t, signedPlus(map[string]string{"meta-inf/manifest.mf": "not the signature's directory\n"})); err == nil {
		t.Fatal("an entry outside META-INF/ that the rebuild lacks passes, and it must be refused")
	}
}

// TestXPICompareRefusesAChangedEntry checks a byte that differs.
func TestXPICompareRefusesAChangedEntry(t *testing.T) {
	signed := signedPlus(nil)
	signed["background.js"] = "console.log(2);\n"
	if err := checkCase(t, signed); err == nil {
		t.Fatal("a changed entry passes, and it must be refused")
	}
}

// TestXPICompareRefusesAnExtraEntry checks a signed entry the rebuild lacks.
func TestXPICompareRefusesAnExtraEntry(t *testing.T) {
	if err := checkCase(t, signedPlus(map[string]string{"extra.js": "not in the rebuild\n"})); err == nil {
		t.Fatal("an extra entry passes, and it must be refused")
	}
}

// TestXPICompareRefusesAMissingEntry checks a rebuild entry the signed archive
// lacks.
func TestXPICompareRefusesAMissingEntry(t *testing.T) {
	signed := signedPlus(nil)
	delete(signed, "popup/popup.js")
	if err := checkCase(t, signed); err == nil {
		t.Fatal("a missing entry passes, and it must be refused")
	}
}
