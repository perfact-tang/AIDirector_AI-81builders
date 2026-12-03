# Cloud Run / Firebase operations

Project: `vibecodingjapan`. The application reuses existing Firebase Auth email/password users. There is no signup UI. Existing providers, Auth users, Firebase rules and other services are unchanged. Images remain externally generated and manually uploaded.

## Scale to zero

Cloud Run service `ai-director`, Tokyo (`asia-northeast1`), uses request-based billing, **minimum 0**, maximum 1 instance, 2 CPU, 2 GiB, concurrency 8, and 1800-second request timeout. No instance is kept permanently warm. Cold starts are expected. Running tasks, Storage, network transfer, build artifacts and inference still incur usage charges.

Cloud Tasks queue `ai-director` invokes the authenticated internal worker. Long-running work stays inside a live worker HTTP request; nothing relies on CPU after returning an HTTP response. The browser can close after submission. Script tasks run generation and validation. Video tasks check the upstream provider every 30 seconds, up to 240 checks, then download the result, mux original narration and save the MP4. The source video and narration remain available for repair.

Storyboard animation batches upload and persist all shot inputs before the app confirms background execution. Each Cloud Tasks delivery advances the batch by one step, using a Storage generation precondition to claim the step and preserve concurrent pause, resume, and stop actions. FFmpeg captures continuity frames inside the worker. Users can check per-shot progress and preview or download completed clips from **Task list**. Pause and stop prevent further submissions while the worker retrieves any result already requested from ai&.

Script workers claim the job with a Storage generation precondition before calling a paid model. An interrupted, ambiguous model call is marked failed instead of silently resubmitting. Video submission similarly creates a persistent request-ID record before uploading or calling the provider. Retrying that same request ID returns the existing record. Download and mux retries never regenerate the upstream video.

Do not raise maximum instances without reviewing cross-instance leases, project update conflicts and FFmpeg concurrency. For storyboard animation jobs beyond the automatic polling window, use **Resume checking** on the task list. If submission is ambiguous, check the ai& console before creating another paid request.

## Storage and identity

Bucket: `vibecodingjapan.firebasestorage.app`. The existing bucket is in US East; Cloud Run is in Tokyo, so cross-region transfer and latency apply. Existing data is not moved.

```
ai-director/users/<base64url(firebase uid)>/
  projects/<project-id>.json
  projects/<project-id>.summary.json
  images/<project-id>/<character-id>.image
  images/<project-id>/<character-id>.image.json
  previews/<project-id>/<character-id>.<generation>.v1.jpg
  project-media/<project-id>/<digest>
  scripts/<job-id>.json
  scripts/<job-id>.claim.json
  animation-tasks/<batch-id>.json
  animation-inputs/<batch-id>/<shot-position>.json
  animation-inputs/<batch-id>/<shot-position>.frame.json
  audio/<hash>.mp3
  videos/<request-id>.json
  videos/<request-id>.provider.mp4
  videos/<request-id>.narration.mp3
  videos/<request-id>.mp4
  videos/<request-id>.reference-<n>.image
```

The existing Firebase rules already deny client access to this new prefix. All access goes through the backend after verifying the user's Firebase session. No public object ACLs, Firebase download tokens or long-lived signed URLs are created. Media is uploaded before completion is acknowledged; local scratch files can be lost without losing completed media. Browser caches are also scoped by UID. Project edits save automatically and have a manual cloud-save button. JSON and ZIP exports remain available.

The dedicated service account is `ai-director-run@vibecodingjapan.iam.gserviceaccount.com`:

- Custom `aiDirectorSession` role: `firebaseauth.users.get` and `firebaseauth.users.createSession` only.
- Bucket `storage.objectAdmin`, conditional on the `ai-director/` object prefix; bucket-level evaluation allows object listing.
- `cloudtasks.enqueuer` only on the application queue.
- `iam.serviceAccountUser` only on itself, for the task's OIDC identity.
- `secretmanager.secretAccessor` only on `ai-director-aiand-key`.

The public service serves the login page. Application APIs require verified Firebase session cookies. Internal workers require a Google OIDC token with the configured audience and the worker's verified service-account email. The browser exchanges a recent Firebase ID token for an HttpOnly, Secure, SameSite=Strict cookie, with CSRF and same-origin checks. API requests check session revocation and disabled users. Logout clears the browser session. No private service credentials are embedded in the frontend bundle; Firebase Web configuration is public.

## Build / redeploy

`Dockerfile` includes Node 24, Python, pinned Edge TTS, FFmpeg/ffprobe and the project-local Skill. Director generation uses ai& HTTPS directly and does not require a local aiand binary or personal Skills folder.

From the project directory, run:

```sh
./deploy.sh
```

This is the only command needed to redeploy the existing `vibecodingjapan / asia-northeast1 / ai-director` service. The script finds the project root automatically, reads the current image for the build cache, builds the current source in Cloud Build, updates the service and checks `/api/health`. It explicitly keeps both service-level and revision-level minimum instances at zero and enables request-based billing.

Only an installed, authenticated Google Cloud CLI is required locally (`gcloud auth login` on a new computer). No local Docker, Firebase CLI, environment-variable file or `/tmp` configuration is needed. Existing Firebase configuration, Storage bucket, Cloud Tasks queue, Secret references, service account and access policy are preserved. The old `scripts/deploy-cloud-run.sh` command delegates to this same entrypoint.

Optional `PROJECT_ID`, `REGION`, `SERVICE` and `REPOSITORY` environment variables select another already-configured service. The script stops before building if that service cannot be read; it never silently creates an unconfigured service. `scripts/provision-cloud.mjs` remains an administrator-only initial resource provisioning tool and is not part of normal redeployment.

`.env`, credentials, local runtimes, generated media and personal files are excluded from the build context. `Dockerfile` packages the runtime dependencies and the project-local Skill. Local-only development remains available without cloud flags.

## Verification and limits

```sh
npm test
npm run test:skills
npm run skills:verify
npm run build
```

Tests cover unsigned requests, CSRF, revoked sessions, cross-user access, persistent images and projects, loss of all local video files, OIDC task identity, worker deduplication and prior media behavior.

Cloud video requests accept at most 24 MiB total JSON, below Cloud Run's request limit. Each character image accepts at most 10 MiB. Opening a project returns text and authenticated media references. Visible character cards request thumbnails, and audio and video are loaded for playback on demand. The animation worker resolves the original cloud assets without routing them through the browser. Explicit JSON export embeds the original images and narration for portability. Older embedded project assets are copied to separate Storage objects on the next project save. The current UI supports existing email/password users; Google login is available only if explicitly enabled in both Firebase and runtime configuration.
