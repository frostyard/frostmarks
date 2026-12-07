package main

import (
	"archive/zip"
	"maps"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// rebuild is the build the signed archives are compared with.
var rebuild = map[string]string{
	"manifest.json":  "{\"version\":\"0.3.0\"}\n",
	"background.js":  "console.log(1);\n",
	"popup/popup.js": "console.log(2);\n",
}

func check(t *testing.T, pairs [][2]string) error {
	t.Helper()
	_, err := compare(t, rebuild, pairs)
	return err
}

// compare runs the command on a signed archive of pairs against the given
// build, and returns the command's output.
func compare(t *testing.T, build map[string]string, pairs [][2]string) (string, error) {
	t.Helper()
	dir := t.TempDir()
	for name, body := range build {
		path := filepath.Join(dir, "build", filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(dir, "signed.xpi")
	handle, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	archive := zip.NewWriter(handle)
	for _, pair := range pairs {
		entry, err := archive.Create(pair[0])
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(pair[1])); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := handle.Close(); err != nil {
		t.Fatal(err)
	}
	var stdout strings.Builder
	err = run(path, filepath.Join(dir, "build"), &stdout)
	return stdout.String(), err
}

// pairsOf renders a signed archive's entries in a fixed order, so that every
// case writes the same archive.
func pairsOf(signed map[string]string) [][2]string {
	names := make([]string, 0, len(signed))
	for name := range signed {
		names = append(names, name)
	}
	sort.Strings(names)
	pairs := make([][2]string, 0, len(names))
	for _, name := range names {
		pairs = append(pairs, [2]string{name, signed[name]})
	}
	return pairs
}

func checkCase(t *testing.T, signed map[string]string) error {
	t.Helper()
	pairs := make([][2]string, 0, len(signed))
	for name, body := range signed {
		pairs = append(pairs, [2]string{name, body})
	}
	return check(t, pairs)
}

func signedPlus(extra map[string]string) map[string]string {
	out := maps.Clone(rebuild)
	maps.Copy(out, extra)
	return out
}

// TestXPICompareIgnoresOnlyMetaInf checks that the signature's own entries
// differ without a failure, and that only the META-INF/ prefix is ignored.
func TestXPICompareIgnoresOnlyMetaInf(t *testing.T) {
	if err := checkCase(t, signedPlus(map[string]string{"META-INF/manifest.mf": "signature\n", "META-INF/mozilla.rsa": "signature bytes\n"})); err != nil {
		t.Fatalf("the signature's entries are refused: %v", err)
	}
	if err := checkCase(t, signedPlus(map[string]string{"meta-inf/manifest.mf": "not the signature's directory\n"})); err == nil {
		t.Fatal("an entry outside META-INF/ that the rebuild lacks passes")
	}
}

// TestXPICompareRefusesAChangedEntry checks a byte that differs.
func TestXPICompareRefusesAChangedEntry(t *testing.T) {
	signed := signedPlus(nil)
	signed["background.js"] = "console.log(2);\n"
	if err := checkCase(t, signed); err == nil {
		t.Fatal("a changed entry passes")
	}
}

// TestXPICompareRefusesAnExtraEntry checks a signed entry the rebuild lacks.
func TestXPICompareRefusesAnExtraEntry(t *testing.T) {
	if err := checkCase(t, signedPlus(map[string]string{"extra.js": "not in the rebuild\n"})); err == nil {
		t.Fatal("an extra entry passes")
	}
	if err := checkCase(t, signedPlus(map[string]string{"META-INFX/x": "not the signature's directory\n"})); err == nil {
		t.Fatal("a META-INF prefix without the slash passes")
	}
	if err := checkCase(t, signedPlus(map[string]string{"popup/": ""})); err == nil {
		t.Fatal("a directory entry outside META-INF/ passes")
	}
	pairs := [][2]string{
		{"manifest.json", rebuild["manifest.json"]},
		{"background.js", rebuild["background.js"]},
		{"popup/popup.js", rebuild["popup/popup.js"]},
		{"popup/popup.js", rebuild["popup/popup.js"]},
	}
	if err := check(t, pairs); err == nil {
		t.Fatal("a duplicate entry passes")
	}
}

// TestXPICompareRefusesAMissingEntry checks a rebuild entry the signed archive
// lacks.
func TestXPICompareRefusesAMissingEntry(t *testing.T) {
	signed := signedPlus(nil)
	delete(signed, "popup/popup.js")
	if err := checkCase(t, signed); err == nil {
		t.Fatal("a missing entry passes")
	}
}

// manifestName is the root manifest's entry, spelled here so that these tests
// build and run against a command that lacks the exception.
const manifestName = "manifest.json"

// withManifest is the signed archive of build with another root manifest.
func withManifest(build map[string]string, manifest string) map[string]string {
	signed := maps.Clone(build)
	signed[manifestName] = manifest
	return signed
}

// TestXPICompareAcceptsManifestWithoutFinalLF checks the 1 accepted change
// (ADR-0011): the signed root manifest.json is the rebuild's without its final
// line feed, and the output names that exception. An identical manifest still
// passes, without the exception.
func TestXPICompareAcceptsManifestWithoutFinalLF(t *testing.T) {
	signed := withManifest(rebuild, strings.TrimSuffix(rebuild[manifestName], "\n"))
	output, err := compare(t, rebuild, pairsOf(signed))
	if err != nil {
		t.Fatalf("the manifest without its final line feed is refused: %v", err)
	}
	if !strings.Contains(output, "manifest.json matched without its final line feed") {
		t.Fatalf("the output does not name the exception: %q", output)
	}
	output, err = compare(t, rebuild, pairsOf(signedPlus(nil)))
	if err != nil {
		t.Fatalf("the identical manifest is refused: %v", err)
	}
	if strings.Contains(output, "without its final line feed") {
		t.Fatalf("the output names the exception for an identical manifest: %q", output)
	}
}

// TestXPICompareRefusesOtherManifestChanges checks that every other difference
// in the root manifest.json fails, including a shorter signed entry when the
// rebuild has no final line feed.
func TestXPICompareRefusesOtherManifestChanges(t *testing.T) {
	const noLF = "{\"version\":\"0.3.0\"}"
	cases := []struct {
		what   string
		build  string
		signed string
	}{
		{"2 final line feeds removed", rebuild[manifestName] + "\n", noLF},
		{"the last byte removed and it is not a line feed", noLF, noLF[:len(noLF)-1]},
		{"a line feed removed elsewhere", "{\n\"version\":\"0.3.0\"\n}\n", "{\n\"version\":\"0.3.0\"}\n"},
		{"a line feed added", rebuild[manifestName], rebuild[manifestName] + "\n"},
		// 1 byte shorter than the rebuilt manifest, closing brace kept, so only
		// the byte comparison can refuse it.
		{"1 changed byte with the final line feed removed", rebuild[manifestName], "{\"version\":\"0.3.1\"}"},
		{"a final byte that is a CR, not a line feed", noLF + "\r", noLF},
		{"shorter signed when the rebuilt manifest has no final line feed", noLF, noLF[:len(noLF)-2]},
	}
	for _, c := range cases {
		t.Run(c.what, func(t *testing.T) {
			build := maps.Clone(rebuild)
			build[manifestName] = c.build
			if _, err := compare(t, build, pairsOf(withManifest(build, c.signed))); err == nil {
				t.Fatalf("%s passes", c.what)
			}
		})
	}
}

// TestXPICompareAppliesTheExceptionOnlyToTheRootManifest checks that the same
// removal in another entry, in a manifest.json below the root, or in an entry
// whose name differs only in case fails, and that the failure names the entry.
func TestXPICompareAppliesTheExceptionOnlyToTheRootManifest(t *testing.T) {
	for _, name := range []string{"background.js", "popup/manifest.json", "Manifest.json"} {
		t.Run(name, func(t *testing.T) {
			const body = "entry\n"
			build := maps.Clone(rebuild)
			build[name] = body
			signed := maps.Clone(build)
			signed[name] = strings.TrimSuffix(body, "\n")
			_, err := compare(t, build, pairsOf(signed))
			if err == nil {
				t.Fatalf("the final line feed removal is accepted for %q", name)
			}
			if !strings.Contains(err.Error(), name) {
				t.Fatalf("the failure for %q names no such entry: %v", name, err)
			}
		})
	}
}

// TestXPICompareKeepsTheEntryChecksDuringTheManifestException checks that an
// archive the exception accepts, with the signature's own entries, still fails
// for an extra entry or a missing entry: the exception ends no comparison early
// and covers no entry set.
func TestXPICompareKeepsTheEntryChecksDuringTheManifestException(t *testing.T) {
	accepted := func() map[string]string {
		signed := withManifest(rebuild, strings.TrimSuffix(rebuild[manifestName], "\n"))
		maps.Copy(signed, map[string]string{
			"META-INF/manifest.mf": "signature\n",
			"META-INF/mozilla.rsa": "signature bytes\n",
		})
		return signed
	}
	if output, err := compare(t, rebuild, pairsOf(accepted())); err != nil {
		t.Fatalf("the accepted archive is refused: %v", err)
	} else if !strings.Contains(output, "matched without its final line feed") {
		t.Fatalf("the output does not name the exception: %q", output)
	}

	extra := accepted()
	extra["extra.js"] = "not in the rebuild\n"
	if _, err := compare(t, rebuild, pairsOf(extra)); err == nil {
		t.Fatal("an extra entry passes while the manifest exception applies")
	}

	missing := accepted()
	delete(missing, "popup/popup.js")
	if _, err := compare(t, rebuild, pairsOf(missing)); err == nil {
		t.Fatal("a missing entry passes while the manifest exception applies")
	}
}
