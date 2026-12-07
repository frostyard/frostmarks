# 0011 — Finish a release after Mozilla's review

- **Status:** Proposed
- **Date:** 2026-12-07

## Context

- **Mozilla's signing can take a day.** Its overview says that signing takes
  up to a day, and longer when a person reviews the version
  ([Extension Workshop](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)).
  [ADR-0010](0010-save-from-a-browser-extension-that-signs-in-through-lodge.md)
  has the release sign the Firefox build as an unlisted add-on and fail if
  signing times out.
- **The first release met that.** The signing job of release `v0.3.0` (run
  47739765451, 2026-12-07) submitted version 0.3.0, which Mozilla held for
  review, and `web-ext sign` gave up after 9 minutes. The tag exists, and the
  run published nothing.
- **A rerun cannot finish it.** `web-ext sign` submits a version on every run.
  The workflow keeps no state between runs, so a rerun on a new runner does
  not pick up the version that waits for review.
- **A hosted job ends after 6 hours.** A single job cannot wait for the
  longest review Mozilla allows.
- **The key stays in 1 job.** The signing job holds the AMO key, checks out no
  code and runs nothing from the build's artifacts. Any new job that holds the
  key has to keep those 3 rules.

## Decision

- **A release waits 15 minutes for Mozilla, then ends pending.** If Mozilla
  has signed the version by then, the run goes on as before: the install check,
  the package and the release. If the version still awaits approval, the
  signing job ends without an error, the later jobs do not run, nothing is
  published, and the run's summary names the add-on and the version number. Any
  other signing failure still fails the run.
- **A second workflow finishes a pending release.** `release-finish.yml` runs
  on `main` by hand, with the tag as its input. Its build job, with no secret,
  refuses a tag that is not a `vX.Y.Z` tag, whose commit is not an ancestor of
  `origin/main`, or that already has a GitHub release, and builds the tag's
  commit. Its fetch job holds the key, checks out no code, and asks Mozilla's
  API for the version whose number is the tag's number. It requires the version
  to be unlisted and signed, and downloads the signed file. It submits nothing
  and creates no version. A check requires every entry of the signed file,
  except `META-INF/`, to equal the rebuilt Firefox build's entry byte for byte.
  The install check, the package and the release then run as in `release.yml`,
  from 1 shared definition.
- **A pending tag is finished, not retagged.** The next version number is for
  the next change.

## Consequences

- A release can take a day or more, and a person starts its second run once
  Mozilla has signed the version.
- The repository gains a second job that holds the AMO key. The workflow checks
  name both and fail on a third.
- The finish run rebuilds the tag's commit, so the build has to reproduce the
  submitted entries. If it does not, the comparison fails and the release does
  not ship. The build is then fixed; the comparison is not loosened.
- A version that Mozilla rejects ends the release: the tag stays, and the next
  version carries the fix.

## Alternatives considered

- **Wait longer in 1 job.** A hosted job ends after 6 hours, and Mozilla's
  stated time is up to a day.
- **Rerun the failed job.** It submits the version again.
- **Tag the next patch version.** It joins the review queue again, and the
  waiting version is wasted.
- **Download the signed file by hand.** The release would no longer use the
  file its own signing step returned, and nothing would check it against the
  tag's build.

## References

- Shapes: [design/browser-extension.md](../design/browser-extension.md)
- Built in: [plan 0002](../plans/0002-browser-extension.md)
- Builds on:
  [ADR-0010](0010-save-from-a-browser-extension-that-signs-in-through-lodge.md),
  [ADR-0007](0007-run-on-lodge-from-a-hand-installed-deb.md)
