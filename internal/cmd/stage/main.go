// Command stage writes the install tree of frostmarks' .deb, under the root that
// nFPM packs into /usr: the app's 2 binaries, its lodge files (app.json, the
// hearth manifest and the tool catalog), its web bundle with the browser
// extension's 2 files and their manifest, its 2 units and its sysusers.d entry
// (docs/specs/lodge-app.md, and lodge's docs/specs/app-contract.md, Install
// layout).
//
//	go run ./internal/cmd/stage -version 0.1.0 -bin build/deb/bin -web web/dist -out build/deb/root \
//	  -extension build/extension-release
//	go run ./internal/cmd/stage -version 0.0.0 -bin build/deb/bin -web web/dist -out build/deb/root \
//	  -extension-unsigned build/extension
//
// The command reads the repository's own files, so it runs from the repository's
// root. It writes nothing outside ROOT/usr, and it refuses a web directory with a
// symlink in it: lodge serves the bundle from root-owned directories, and a link
// could point anywhere.
package main

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"

	marksv1 "github.com/frostyard/frostmarks/gen/go/frostyard/frostmarks/v1"
	"github.com/frostyard/frostmarks/internal/catalog"
)

// The files of the install tree, relative to ROOT/usr, and their sources in the
// repository.
const (
	// usrDir is the tree's only directory: an install writes /usr.
	usrDir = "usr"
	// appDir is the app's directory under /usr/share/lodge/apps.
	appDir = "share/lodge/apps/marks"
	// manifestSource is the hearth manifest that the install copies.
	manifestSource = "gen/manifest.json"
	// appJSONSource is the app's lodge manifest, whose version the command
	// sets.
	appJSONSource = "packaging/lodge/app.json"
	// systemdSource is the directory of the app's 2 units.
	systemdSource = "packaging/systemd"
	// sysusersSource is the app's sysusers.d entry.
	sysusersSource = "packaging/sysusers.d/frostmarks.conf"
	// binaryPerm is the permission of a binary.
	binaryPerm = 0o755
	// filePerm is the permission of every other file.
	filePerm = 0o644
	// dirPerm is the permission of every directory of the tree.
	dirPerm = 0o755
)

// binaries are the app's 2 binaries, from -bin into usr/bin.
var binaries = []string{"frostmarksd", "marksctl"}

// units are the app's 2 units, from packaging/systemd into the units' directory.
var units = []string{"frostmarks.service", "frostmarks.socket"}

// webEntry is the file that a web bundle must hold, and its icon.
const (
	// webIndex is the bundle's page.
	webIndex = "index.html"
	// webIcon is the app's icon, which app.json names.
	webIcon = "icon.svg"
)

// The browser extension's files, under the web bundle's extension/ directory
// (docs/specs/lodge-app.md, the browser extension).
const (
	// extensionDirName is the extension's directory in the web bundle.
	extensionDirName = "extension"
	// firefoxName is the signed Firefox add-on of a release, and the unsigned
	// archive of a development tree.
	firefoxName = "frostmarks-firefox.xpi"
	// chromiumName is the Chromium build's archive.
	chromiumName = "frostmarks-chromium.zip"
	// filesName is the manifest of the 2 files.
	filesName = "files.json"
	// firefoxTarget and chromiumTarget are the build directories that a
	// development tree archives, under -extension-unsigned.
	firefoxTarget  = "firefox"
	chromiumTarget = "chromium"
)

func main() {
	version := flag.String("version", "", "the app's version, which app.json names")
	binDir := flag.String("bin", "", "the directory of the 2 built binaries")
	webDir := flag.String("web", "", "the directory of the built web bundle")
	out := flag.String("out", "", "the root of the install tree: the command writes OUT/usr")
	extension := flag.String("extension", "", "the directory of the release's signed .xpi and Chromium .zip")
	unsigned := flag.String("extension-unsigned", "", "the build/extension directory of an unsigned development tree")
	flag.Parse()
	opts := options{
		version:   *version,
		binDir:    *binDir,
		webDir:    *webDir,
		out:       *out,
		extension: *extension,
		unsigned:  *unsigned,
	}
	if err := stage(opts); err != nil {
		fmt.Fprintf(os.Stderr, "stage: %v\n", err)
		os.Exit(1)
	}
}

// options are the command's inputs: the tree's version and 3 sources, its
// destination, and the extension files, either a release's signed pair or an
// unsigned build to archive.
type options struct {
	// version is the app's version, which app.json names.
	version string
	// binDir is the directory of the 2 built binaries.
	binDir string
	// webDir is the directory of the built web bundle.
	webDir string
	// out is the root of the install tree.
	out string
	// extension is the directory of a release's signed .xpi and its .zip.
	extension string
	// unsigned is the build/extension directory of a development tree.
	unsigned string
}

// stage writes the install tree of 1 version under out.
func stage(opts options) error {
	switch {
	case opts.version == "":
		return errors.New("-version is required")
	case opts.binDir == "":
		return errors.New("-bin is required")
	case opts.webDir == "":
		return errors.New("-web is required")
	case opts.out == "":
		return errors.New("-out is required")
	case opts.extension != "" && opts.unsigned != "":
		return errors.New("-extension and -extension-unsigned are exclusive: a tree is signed or unsigned")
	}
	version, binDir, webDir, out := opts.version, opts.binDir, opts.webDir, opts.out
	// A web directory without its page or its icon would install an app that
	// lodge disables, so the tree is refused instead.
	for _, name := range []string{webIndex, webIcon} {
		if err := requireFile(filepath.Join(webDir, name)); err != nil {
			return fmt.Errorf("the web directory %s: %w", webDir, err)
		}
	}
	usr := filepath.Join(out, usrDir)
	for _, rel := range []string{
		"bin",
		appDir,
		filepath.Join(appDir, "web"),
		"lib/systemd/system",
		"lib/sysusers.d",
	} {
		if err := makeDir(filepath.Join(usr, rel)); err != nil {
			return err
		}
	}
	for _, name := range binaries {
		if err := copyFile(filepath.Join(binDir, name), filepath.Join(usr, "bin", name), binaryPerm); err != nil {
			return err
		}
	}
	if err := writeAppJSON(filepath.Join(usr, appDir, "app.json"), version); err != nil {
		return err
	}
	if err := copyFile(manifestSource, filepath.Join(usr, appDir, "manifest.json"), filePerm); err != nil {
		return err
	}
	tools, err := catalog.Tools(marksv1.MarksTools(nil))
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(usr, appDir, "tools.json"), tools, filePerm); err != nil {
		return fmt.Errorf("write the tool catalog: %w", err)
	}
	if err := os.Chmod(filepath.Join(usr, appDir, "tools.json"), filePerm); err != nil {
		return fmt.Errorf("set the permission of the tool catalog: %w", err)
	}
	for _, name := range units {
		if err := copyFile(filepath.Join(systemdSource, name), filepath.Join(usr, "lib/systemd/system", name), filePerm); err != nil {
			return err
		}
	}
	if err := copyFile(sysusersSource, filepath.Join(usr, "lib/sysusers.d/frostmarks.conf"), filePerm); err != nil {
		return err
	}
	web := filepath.Join(usr, appDir, "web")
	if err := copyTree(webDir, web); err != nil {
		return err
	}
	switch {
	case opts.extension != "":
		return stageSignedExtension(filepath.Join(web, extensionDirName), opts.extension)
	case opts.unsigned != "":
		return stageUnsignedExtension(filepath.Join(web, extensionDirName), opts.unsigned)
	}
	return nil
}

// stagedFile is 1 file of the extension's files.json: its name in the
// extension directory, its size, its SHA-256 and whether Firefox signed it.
type stagedFile struct {
	// Name is the file's name.
	Name string `json:"name"`
	// Size is the file's size in bytes.
	Size int64 `json:"size"`
	// SHA256 is the file's SHA-256, in lower-case hexadecimal.
	SHA256 string `json:"sha256"`
	// Signed is true for a release's signed .xpi.
	Signed bool `json:"signed"`
}

// stagedFiles is files.json: the 2 files of 1 version's extension directory.
type stagedFiles struct {
	// Files are the files, the Firefox .xpi first.
	Files []stagedFile `json:"files"`
}

// stageSignedExtension copies a release's signed Firefox .xpi and Chromium .zip
// from dir into the tree's extension directory, and writes files.json: the
// hashes are the files' own bytes, so the .deb ships the archive that Firefox
// accepted.
func stageSignedExtension(target, dir string) error {
	if err := makeDir(target); err != nil {
		return err
	}
	files, err := copyExtensionFiles(target, dir)
	if err != nil {
		return err
	}
	return writeStagedFiles(target, files)
}

// stageUnsignedExtension archives the 2 unsigned builds under dir, firefox/ and
// chromium/, into the tree's extension directory, and writes files.json with
// signed false: a development tree, for the browser checks, and never a
// release.
func stageUnsignedExtension(target, dir string) error {
	if err := makeDir(target); err != nil {
		return err
	}
	files := make([]stagedFile, 0, 2)
	for _, one := range []struct {
		// source is the build directory's name.
		source string
		// name is the archive's name in the tree.
		name string
	}{
		{firefoxTarget, firefoxName},
		{chromiumTarget, chromiumName},
	} {
		staged, err := zipTree(filepath.Join(dir, one.source), filepath.Join(target, one.name))
		if err != nil {
			return fmt.Errorf("the unsigned %s build: %w", one.source, err)
		}
		staged.Signed = false
		files = append(files, staged)
	}
	return writeStagedFiles(target, files)
}

// copyExtensionFiles copies the 2 release files from dir into target, and it
// returns their records: a release's files are signed.
func copyExtensionFiles(target, dir string) ([]stagedFile, error) {
	files := make([]stagedFile, 0, 2)
	for _, name := range []string{firefoxName, chromiumName} {
		source := filepath.Join(dir, name)
		if err := requireFile(source); err != nil {
			return nil, fmt.Errorf("the extension directory %s: %w", dir, err)
		}
		hash, err := sha256File(source)
		if err != nil {
			return nil, err
		}
		dest := filepath.Join(target, name)
		if err := copyFile(source, dest, filePerm); err != nil {
			return nil, err
		}
		info, err := os.Stat(dest)
		if err != nil {
			return nil, fmt.Errorf("stat %s: %w", dest, err)
		}
		files = append(files, stagedFile{Name: name, Size: info.Size(), SHA256: hash, Signed: true})
	}
	return files, nil
}

// writeStagedFiles writes files.json into target, indented and ending with 1
// newline.
func writeStagedFiles(target string, files []stagedFile) error {
	encoded, err := json.MarshalIndent(stagedFiles{Files: files}, "", "  ")
	if err != nil {
		return fmt.Errorf("write %s: %w", filesName, err)
	}
	path := filepath.Join(target, filesName)
	if err := os.WriteFile(path, append(encoded, '\n'), filePerm); err != nil {
		return fmt.Errorf("write %s: %w", path, err)
	}
	if err := os.Chmod(path, filePerm); err != nil {
		return fmt.Errorf("set the permission of %s: %w", path, err)
	}
	return nil
}

// sha256File returns the SHA-256 of 1 regular file, in lower-case hexadecimal.
func sha256File(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("read %s: %w", path, err)
	}
	defer func() {
		_ = file.Close()
	}()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", fmt.Errorf("read %s: %w", path, err)
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// zipTree writes the regular files of 1 directory into 1 zip archive, with
// their names relative to it, and it returns the archive's record. A symlink is
// an error, as it is for the web bundle: an install writes root's files.
func zipTree(src, dst string) (stagedFile, error) {
	if info, err := os.Stat(src); err != nil || !info.IsDir() {
		return stagedFile{}, fmt.Errorf("the build directory %s is missing", src)
	}
	target, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, filePerm)
	if err != nil {
		return stagedFile{}, fmt.Errorf("write %s: %w", dst, err)
	}
	writer := zip.NewWriter(target)
	walkErr := filepath.WalkDir(src, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			// The archive's entries are its files, under plain names.
			return nil
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("%s is no directory and no regular file, and an extension build holds neither links nor devices", path)
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		body, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		member, err := writer.Create(filepath.ToSlash(rel))
		if err != nil {
			return err
		}
		if _, err := member.Write(body); err != nil {
			return err
		}
		return nil
	})
	closeErr := writer.Close()
	if walkErr != nil || closeErr != nil {
		_ = target.Close()
		return stagedFile{}, errors.Join(walkErr, closeErr)
	}
	if err := target.Close(); err != nil {
		return stagedFile{}, fmt.Errorf("write %s: %w", dst, err)
	}
	if err := os.Chmod(dst, filePerm); err != nil {
		return stagedFile{}, fmt.Errorf("set the permission of %s: %w", dst, err)
	}
	hash, err := sha256File(dst)
	if err != nil {
		return stagedFile{}, err
	}
	info, err := os.Stat(dst)
	if err != nil {
		return stagedFile{}, fmt.Errorf("stat %s: %w", dst, err)
	}
	return stagedFile{Name: filepath.Base(dst), Size: info.Size(), SHA256: hash}, nil
}

// makeDir makes 1 directory, and its parents, with the tree's permission.
//
// os.MkdirAll masks the permission with the process's umask, and the install
// tree's modes are exact: each directory that the call makes is set to the tree's
// mode once it exists.
func makeDir(dir string) error {
	missing, err := missingDirs(dir)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, dirPerm); err != nil {
		return fmt.Errorf("make the directory %s: %w", dir, err)
	}
	for _, path := range missing {
		if err := os.Chmod(path, dirPerm); err != nil {
			return fmt.Errorf("set the permission of %s: %w", path, err)
		}
	}
	return nil
}

// missingDirs returns the directories of 1 path that are not there, from the path
// itself up to the first directory that is.
func missingDirs(dir string) ([]string, error) {
	var missing []string
	for path := filepath.Clean(dir); ; path = filepath.Dir(path) {
		if _, err := os.Lstat(path); err == nil {
			return missing, nil
		}
		missing = append(missing, path)
		if parent := filepath.Dir(path); parent == path {
			return missing, nil
		}
	}
}

// requireFile checks that 1 path is a regular file.
func requireFile(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s is no regular file", path)
	}
	return nil
}

// copyFile copies 1 regular file to 1 path, with the given permission.
func copyFile(src, dst string, perm os.FileMode) error {
	if err := requireFile(src); err != nil {
		return err
	}
	source, err := os.Open(src)
	if err != nil {
		return fmt.Errorf("read %s: %w", src, err)
	}
	defer func() {
		_ = source.Close()
	}()
	target, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, perm)
	if err != nil {
		return fmt.Errorf("write %s: %w", dst, err)
	}
	if _, err := io.Copy(target, source); err != nil {
		_ = target.Close()
		return fmt.Errorf("write %s: %w", dst, err)
	}
	if err := target.Close(); err != nil {
		return fmt.Errorf("write %s: %w", dst, err)
	}
	// The open file's permission is the umask's, and the tree's is exact.
	if err := os.Chmod(dst, perm); err != nil {
		return fmt.Errorf("set the permission of %s: %w", dst, err)
	}
	return nil
}

// copyTree copies the directory src into dst: its directories (0755) and its
// regular files (0644). A symlink, a device or a named pipe is an error, because
// the bundle is root's, and lodge serves it from there.
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		switch {
		case entry.IsDir():
			return makeDir(target)
		case entry.Type().IsRegular():
			return copyFile(path, target, filePerm)
		}
		return fmt.Errorf("%s is no directory and no regular file, and a web bundle holds neither links nor devices", path)
	})
}

// writeAppJSON writes the app's lodge manifest at dst: the repository's app.json,
// with the version set, indented, and ending with 1 newline.
//
// The members are written in the order of their names, which is no change that
// lodge reads: it parses the file as a JSON object.
func writeAppJSON(dst, version string) error {
	data, err := os.ReadFile(appJSONSource)
	if err != nil {
		return fmt.Errorf("read %s: %w", appJSONSource, err)
	}
	var app map[string]json.RawMessage
	if err := json.Unmarshal(data, &app); err != nil {
		return fmt.Errorf("read %s: %w", appJSONSource, err)
	}
	encoded, err := json.Marshal(version)
	if err != nil {
		return fmt.Errorf("write the version %q: %w", version, err)
	}
	app["version"] = encoded
	out, err := json.MarshalIndent(app, "", "  ")
	if err != nil {
		return fmt.Errorf("write %s: %w", dst, err)
	}
	if err := os.WriteFile(dst, append(out, '\n'), filePerm); err != nil {
		return fmt.Errorf("write %s: %w", dst, err)
	}
	if err := os.Chmod(dst, filePerm); err != nil {
		return fmt.Errorf("set the permission of %s: %w", dst, err)
	}
	return nil
}
