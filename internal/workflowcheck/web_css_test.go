package workflowcheck

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestWebCSSGuardIsInCIPR checks that the pull request's gate builds the
// production CSS and checks the sheet's rules (frostmarks#53): make ci runs
// web-css-check, which depends on web-build, so the gate shares that recipe,
// and hands the emitted dist to web/scripts/check-dialog-css.mjs.
func TestWebCSSGuardIsInCIPR(t *testing.T) {
	makefile, err := os.ReadFile(filepath.Join("..", "..", "Makefile"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(makefile), "\n")
	var ci, target, recipe string
	for i, line := range lines {
		if strings.HasPrefix(line, "ci:") {
			ci = line
		}
		if strings.HasPrefix(line, "web-css-check:") {
			target = line
			if i+1 < len(lines) {
				recipe = lines[i+1]
			}
		}
	}
	if !strings.Contains(ci, "web-css-check") {
		t.Error("make ci runs no web-css-check")
	}
	// The gate shares web-build's recipe instead of building its own way.
	if fields := strings.Fields(target); len(fields) < 2 || !strings.Contains(strings.Join(fields[1:], " "), "web-build") {
		t.Errorf("%q does not depend on web-build", target)
	}
	// The recipe is the line after the target's own line.
	if !strings.Contains(recipe, "scripts/check-dialog-css.mjs dist") {
		t.Errorf("web-css-check runs %q, want it to run scripts/check-dialog-css.mjs dist", strings.TrimSpace(recipe))
	}
	if _, err := os.Stat(filepath.Join("..", "..", "web", "scripts", "check-dialog-css.mjs")); err != nil {
		t.Errorf("web/scripts/check-dialog-css.mjs: %v", err)
	}
}
