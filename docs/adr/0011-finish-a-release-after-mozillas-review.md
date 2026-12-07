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
  the package and the release. The run ends pending only when Mozilla's version
  detail for this add-on and this version shows the file awaiting review. Then
  the signing job ends without an error, the later jobs do not run, nothing is
  published, and the run's summary names the add-on and the version number. A
  missing or rejected version, an authentication or network error, and any
  other state fail the run.
- **A second workflow finishes a pending release.** `release-finish.yml` runs
  on `main` by hand, with the tag as its input. Its build job, with no secret,
  refuses a tag that is not a `vX.Y.Z` tag, whose commit is not an ancestor of
  `origin/main`, or that already has a GitHub release, and builds the tag's
  commit with the pinned toolchain and the tag's version. Its fetch job holds
  the key, checks out no code, and asks Mozilla's API for the version whose
  number is the tag's number, with the add-on owner's token. It requires the
  response to name the unlisted channel, that version and a signed file, and
  downloads the file from Mozilla's own host, sending the credential nowhere
  else. It checks the file against the digest in the response. It submits
  nothing and creates no version. A check requires the entries of the signed
  file, except `META-INF/`, to be the rebuilt Firefox build's entries, byte for
  byte, with 1 exception: Mozilla's signing removes the final line feed of the
  root `manifest.json`, so that entry may be the rebuilt one without its final
  line feed, and nothing else. The install check, the package and the release then run as in
  `release.yml`, from 1 shared definition that receives no secret. The install
  check in Firefox ESR stays mandatory.
- **Both workflows run 1 at a time for a tag.** They share a concurrency
  group, and the release job refuses to publish when the tag already has a
  GitHub release.
- **A pending tag is finished, not retagged.** The next version number is for
  the next change.

## Consequences

- A release can take a day or more, and a person starts its second run once
  Mozilla has signed the version.
- The repository gains a third job that holds the AMO key. The workflow checks
  allow exactly these 3: the release's signing job, the finish workflow's
  fetch job and the second job of `amo-validate.yml`. Each has 1 step that holds
  the key and checks out no code, and no secret is passed to the shared
  workflow. No secret job runs the extension's build, its source or a payload
  from Mozilla. The release's signing job keeps its 1 exception: the pinned
  `web-ext` of the secretless signer job, after its digest is checked, which
  the existing signer guards require. The finish fetch job and the validation
  job run no artifact content at all.
- The finish run rebuilds the tag's commit, so the build has to reproduce the
  submitted entries. The 2 unsigned builds of `v0.3.0` and of its validation
  differ only in the manifest's version, which supports this. If a rebuild does
  not match, the comparison fails and the release does not ship. The build is
  then fixed; the comparison is not loosened for a rebuild difference.
- Mozilla's signing changes 1 byte of the payload: it drops the final line
  feed of `manifest.json` (signed `v0.3.0`, 2026-12-07, finish run
  47912603317, whose rebuild matched the unsigned release build byte for
  byte). The comparison allows exactly that change, for that entry. Any other
  change Mozilla makes fails the comparison, and needs its own decision.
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
- **Compare `manifest.json` as parsed JSON.** It would accept any change of
  whitespace, key order or number format, where Mozilla made 1.
- **Build `manifest.json` with no final line feed.** It cannot finish a tag
  already built with one, since the rebuild uses the tag's source, and it
  would break again if Mozilla's handling changed.

## References

- Shapes: [design/browser-extension.md](../design/browser-extension.md)
- Built in: [plan 0002](../plans/0002-browser-extension.md)
- Builds on:
  [ADR-0010](0010-save-from-a-browser-extension-that-signs-in-through-lodge.md),
  [ADR-0007](0007-run-on-lodge-from-a-hand-installed-deb.md)
