# End-to-End Workflows

This document details the critical user and system workflows across the application lifecycle.

---

## 1. Workflow: Complete Incident Lifecycle (Report to Verification)

```mermaid
stateDiagram-v2
    [*] --> ASSIGNED: Reported, round-robin picks a coordinator
    [*] --> REPORTED: Reported, no coordinator available
    REPORTED --> ASSIGNED: Assigned by hand
    ASSIGNED --> ACCEPTED: Assignee accepts
    ASSIGNED --> IN_PROGRESS: Assignee starts right away
    ACCEPTED --> IN_PROGRESS: Work begins on-site
    ACCEPTED --> RESOLVED: Work completed
    IN_PROGRESS --> RESOLVED: Work completed
    RESOLVED --> VERIFIED: Supervisor/Admin verifies
    RESOLVED --> CLOSED: Supervisor/Admin closes
    VERIFIED --> CLOSED: Supervisor/Admin closes
    RESOLVED --> IN_PROGRESS: Reopened
    VERIFIED --> IN_PROGRESS: Verification overturned

    REPORTED --> ESCALATED: Overdue
    ASSIGNED --> ESCALATED: Overdue
    ACCEPTED --> ESCALATED: Overdue
    IN_PROGRESS --> ESCALATED: Overdue
    ESCALATED --> IN_PROGRESS: Work resumes
    ESCALATED --> RESOLVED: Work completed
    ESCALATED --> ASSIGNED: Reassigned

    REPORTED --> REJECTED: Supervisor/Admin rejects
    CLOSED --> [*]
    REJECTED --> [*]
```

To keep the diagram readable, two things are left out: a supervisor or admin can reject any item that is still open, and open items can be reassigned, which returns them to `ASSIGNED`. `BR-ISSUE-02` and `BR-ISSUE-06` in [`BUSINESS_RULES.md`](BUSINESS_RULES.md) say exactly who may do what. Every live event below goes only to the people who may see the issue (`BR-COMMS-03`).

### Steps & State Changes

1. **Step 1: Incident Creation (`REPORTED` / `ASSIGNED`)**
   - **Trigger:** Citizen opens `/report`, captures device GPS coordinates, enters title and description, and optionally attaches a photo.
   - **System Logic:** Backend checks for active `STAFF` with `COORDINATOR` designation. Assigns the next in round-robin order and marks status `ASSIGNED` (`BR-ISSUE-01`). If no coordinator exists, status is `REPORTED`.
   - **Side Effects:** Emits `issue:new`; notifies the coordinator, or every supervisor and admin if there is none. The photo is uploaded in a second request; if it is refused, the report still exists and the page says so.

2. **Step 2: Task Acceptance (`ACCEPTED`)**
   - **Trigger:** Assigned coordinator receives notification and clicks "Accept".
   - **System Logic:** `PATCH /issues/:id/status` `{ status: "ACCEPTED" }`. Updates `acceptedAt = now()`.
   - **Side Effects:** Emits `issue:updated`.

3. **Step 3: On-Site Execution (`IN_PROGRESS`)**
   - **Trigger:** Coordinator begins field work and updates status to `IN_PROGRESS`.
   - **Side Effects:** Emits `issue:updated`.

4. **Step 4: Resolution Submission (`RESOLVED`)**
   - **Trigger:** Coordinator completes work, optionally uploads a resolution photo via `POST /issues/:id/attachments`, and marks status `RESOLVED`.
   - **System Logic:** Updates `resolvedAt = now()`.
   - **Side Effects:** Emits `issue:updated`.

5. **Step 5: Supervisory Verification (`VERIFIED`)**
   - **Trigger:** Supervisor or Admin reviews the work and marks the ticket `VERIFIED`, or sends it back to `IN_PROGRESS`.
   - **Permission Check:** If requester is not `SUPERVISOR` or `ADMIN`, request is rejected with `403 Forbidden`.
   - **System Logic:** Updates `verifiedAt = now()`.
   - **Side Effects:** Emits `issue:updated`.

6. **Step 6: Final Closure (`CLOSED`)**
   - **Trigger:** Supervisor or Admin marks the issue `CLOSED`. Nothing can be changed after that.
   - **System Logic:** Updates `closedAt = now()`.

---

## 2. Workflow: Background 2-Hour SLA Escalation

```mermaid
sequenceDiagram
    autonumber
    participant Cron as Escalation Engine (Cron every 30m)
    participant DB as Prisma / Postgres
    participant WS as Socket.io Gateway
    actor Manager as Managers, or supervisors and admins

    Cron->>Cron: Fires at scheduled 30-minute interval
    Cron->>DB: Finds open issues created over 2 hours ago and open tasks past their deadline
    DB-->>Cron: Returns them with the assignee's active managers
    loop For each overdue item
        Cron->>DB: Sets ESCALATED if the status is still the same, and writes the audit record
        Cron->>WS: Emits issue:updated to the people who may see it
        Cron->>DB: Creates a notification for every recipient
        Cron->>WS: Emits notification:new to each recipient
        WS-->>Manager: Notification appears in the web app
    end
```

The recipients are the assignee's active direct managers. If there are none, or nobody is assigned, they are all active supervisors and admins (`BR-ESCALATE-02`).

---

## 3. Workflow: Real-Time Field Personnel Tracking

1. **Activation:** Field staff member signs in and turns on location sharing. Nothing is accepted while it is off.
2. **Geolocation Subscription:** `LocationSharingProvider` watches `navigator.geolocation` in one place for the whole app, so changing page does not interrupt it.
3. **Emit Telemetry:** The browser sends each new position, and repeats the last one every minute when the person stands still:
   ```json
   "location:update": { "lat": 28.6139, "lng": 77.2090, "accuracy": 5 }
   ```
4. **Relay & Storage:**
   - Server relays coordinates to `managers_of:<userId>` and `all_locations`, at most once every 2 seconds per person.
   - Server writes a historical record to `LocationHistory` table, at most once every 15 seconds per person.
5. **Visualization:** Direct managers, supervisors, admins and the `MANAGER` designation see the marker move on the dashboard (`/`) and on `/map` without reloading. After 5 minutes without a position it is shown as stale.
6. **End:** Switching sharing off or signing out removes the marker. Closing the app only stops the updates.

---

## 4. Workflow: WebRTC Encrypted Voice/Video Calling

1. **Initiate:** User clicks "Call" or "Video Call" on a person, for example in `/team` or `/calls`. The browser asks for the microphone (and camera); without a camera the call continues with sound only.
2. **Ring Recipient:** The caller's browser sends an SDP offer through `call:signal`. The server checks that the two may call each other (`BR-COMMS-02`), adds the caller's name and relays it to `user:<recipientId>`. If the recipient is offline or already in a call, the caller is told at once.
3. **Acceptance:** Recipient clicks "Accept". Their browser sends its SDP answer through `call:signal`, then `call:accept`.
4. **Connection:** Both browsers exchange ICE candidates and connect directly, or through a TURN relay if one is configured (`ISSUE-04`).
5. **Termination:** Declining or ending the call, closing the page, or 45 seconds without an answer sends `call:reject` with the reason. Both browsers release the microphone and camera.

The API can also record calls (`POST /calls/initiate`, `PATCH /calls/:id/status`, `GET /calls`). The web app does not use these endpoints yet, so there is no call history.

---

## 5. Workflow: Team Radio

1. **Tune in:** A staff member opens `/radio`, sets a frequency or picks one that is in use, and switches on. The browser sends `radio:join`.
2. **Talk:** They hold the button (or the space bar). The browser opens the microphone and asks for the frequency with `radio:talk`. The button shows "On air" once it is theirs; what was said in between is sent along.
3. **Listen:** Everybody else on the frequency hears the voice and sees the name. Their own button shows "Listening", and pressing it says who is talking.
4. **Finish:** Letting go sends another 0.2 s, closes the microphone and frees the frequency with `radio:release`. The others hear a short tone.
5. **Interruptions:** Losing the connection, hiding the page or a call ends the transmission. After a reconnect or a reload the browser tunes in again by itself.
