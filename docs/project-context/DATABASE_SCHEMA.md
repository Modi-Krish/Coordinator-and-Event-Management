# Database Schema Reference

**Database Engine:** PostgreSQL (Supabase Hosted)  
**ORM:** Prisma ORM v5 (`apps/api/prisma/schema.prisma`)  
**Connection Architecture:**
- `DATABASE_URL`: Transaction/Session connection pooling URL.
- `DIRECT_URL`: Direct connection URL used by Prisma CLI commands.

---

## 1. Entity Relationship Diagram

```mermaid
erDiagram
    Organization ||--o{ Department : "has"
    Department ||--o{ User : "contains"
    City ||--o{ Ward : "contains"
    City ||--o{ Issue : "located in"
    Ward ||--o{ Issue : "located in"

    User ||--o{ UserRelationship : "manager"
    User ||--o{ UserRelationship : "subordinate"
    User ||--o{ Issue : "reports"
    User ||--o{ Issue : "assigned to"
    User ||--o{ IssueStatusHistory : "changes status"
    User ||--o{ IssueAttachment : "uploads"
    User ||--o{ LocationHistory : "records GPS"
    User ||--o{ Notification : "receives"
    User ||--o{ Call : "initiates"
    User ||--o{ Call : "receives"
    User ||--o{ AuditLog : "acts on"

    Issue ||--o{ IssueStatusHistory : "tracks"
    Issue ||--o{ IssueAttachment : "contains"
```

---

## 2. Models & Field Definitions

### 2.1 `User`
Primary identity and profile table synchronized with Supabase Auth.
- `id` (String, `@id @default(uuid())`): Matches Supabase Auth `auth.users.id`.
- `employeeId` (String, `@unique`, Optional): Unique institutional ID.
- `name` (String): Full display name.
- `email` (String, `@unique`): User email address.
- `phone` (String, Optional): Phone number.
- `passwordHash` (String): Unused legacy column. New rows store `''`, nothing reads it, and the API never returns it. Supabase Auth holds the credentials.
- `roles` (`Role[]`, `@default([CITIZEN])`): Array of enum roles (`CITIZEN`, `STAFF`, `SUPERVISOR`, `ADMIN`).
- `designations` (`String[]`, `@default([])`): Array of specific functional titles (`STUDENT`, `COORDINATOR`, `FACULTY`, `MANAGER`, `INTERN`, `CORE`).
- `departmentId` (String, Optional, FK -> `Department.id`).
- `profilePhotoUrl` (String, Optional).
- `status` (`UserStatus`, `@default(OFFLINE)`): `ONLINE`, `AVAILABLE`, `BUSY`, `ON_TASK`, `ON_BREAK`, `OFFLINE`, `EMERGENCY`. Nothing updates it yet, so it does not show who is online.
- `isActive` (Boolean, `@default(true)`): `false` blocks sign-in, every request and new socket connections.
- `locationSharingEnabled` (Boolean, `@default(false)`): The user's own switch; position updates are refused while it is off.
- `lastLocationAt` (DateTime, Optional): Time of the last stored position.
- `lastLoginAt` (DateTime, Optional): Set on each successful sign-in.
- `createdAt`, `updatedAt` (DateTime).

### 2.2 `UserRelationship`
Enforces direct reporting hierarchy across staff and supervisors.
- `id` (String, `@id @default(uuid())`).
- `managerUserId` (String, FK -> `User.id`).
- `subordinateUserId` (String, FK -> `User.id`).
- `relationshipType` (String): e.g., `'DIRECT_REPORT'`.
- `createdAt` (DateTime).
- **Constraints:** `@@unique([managerUserId, subordinateUserId])`.
- **Naming trap:** on `User`, the relation `managerRelations` lists the rows in which that user **is the manager** (their reports). To find a user's own managers, use `subordinateRelations`. Mixing them up broke the escalation job once (`BR-ESCALATE-02`).

### 2.3 `Issue`
Central ticket model representing both civic incidents and assigned operational tasks.
- `id` (String, `@id @default(uuid())`).
- `issueNumber` (String, `@unique @default(cuid())`): Tracking identifier (a generated cuid, not a running number).
- `reportedById` (String, FK -> `User.id`).
- `assignedToId` (String, Optional, FK -> `User.id`).
- `cityId` (String, Optional, FK -> `City.id`).
- `wardId` (String, Optional, FK -> `Ward.id`).
- `title` (String): Brief summary.
- `description` (String, Optional): Detailed issue report.
- `priority` (`Priority`, `@default(MEDIUM)`): `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`.
- `status` (`IssueStatus`, `@default(REPORTED)`): Current ticket lifecycle phase.
- `category` (String, Optional): e.g. `'Infrastructure'`, `'Plumbing'`, `'Electrical'`.
- `type` (`IssueType`, `@default(ISSUE)`): Enum `ISSUE` (civic incident) or `TASK` (internal task).
- `restrictToRole` (`Role`, Optional): Restricts handling to a specific role.
- `locationLat` (Float, Optional): WGS-84 latitude coordinate.
- `locationLng` (Float, Optional): WGS-84 longitude coordinate.
- `address` (String, Optional): Physical address/location text.
- `deadline` (DateTime, Optional).
- `startedAt`, `reportedAt`, `acceptedAt`, `resolvedAt`, `verifiedAt`, `closedAt` (DateTime, Optional).
- `createdAt`, `updatedAt` (DateTime).

### 2.4 `IssueStatusHistory`
Audit record capturing chronological state transitions.
- `id` (String, `@id @default(uuid())`).
- `issueId` (String, FK -> `Issue.id`).
- `changedById` (String, FK -> `User.id`).
- `oldStatus` (`IssueStatus`, Optional).
- `newStatus` (`IssueStatus`).
- `remarks` (String, Optional).
- `locationLat`, `locationLng` (Float, Optional).
- `previousAssigneeId`, `newAssigneeId` (String, Optional): User ids without a foreign key.
- `assignmentMethod` (String, Optional): `'ROUND_ROBIN'`, `'DIRECT'` or `'MANUAL_REASSIGN'`.
- `createdAt` (DateTime, `@default(now())`).

### 2.5 `IssueAttachment`
File attachments (photos, documents) associated with an issue.
- `id` (String, `@id @default(uuid())`).
- `issueId` (String, FK -> `Issue.id`).
- `uploadedById` (String, FK -> `User.id`).
- `fileUrl` (String): Stored path (e.g., `/uploads/issues/<id>/filename.jpg`). The path alone opens nothing (`403`): the API returns it with an expiring signature (`BR-ISSUE-09`).
- `fileType` (String, Optional): Extension (e.g. `jpg`, `png`).
- `mimeType` (String, Optional): e.g. `image/jpeg`.
- `fileSize` (BigInt, Optional): Size in bytes; returned as a JSON number.
- `createdAt` (DateTime, `@default(now())`).

### 2.6 `LocationHistory`
Geospatial GPS telemetry breadcrumb log.
- `id` (String, `@id @default(uuid())`).
- `userId` (String, FK -> `User.id`).
- `latitude` (Float), `longitude` (Float).
- `accuracy` (Float, Optional): Accuracy radius in meters.
- `recordedAt` (DateTime, `@default(now())`).

### 2.7 `Notification`
In-app notification records.
- `id` (String, `@id @default(uuid())`).
- `recipientId` (String, FK -> `User.id`).
- `type` (String): e.g., `'ISSUE_ASSIGNED'`, `'ESCALATION'`.
- `title` (String), `message` (String).
- `referenceType` (String, Optional): e.g., `'ISSUE'`.
- `referenceId` (String, Optional): Target entity ID.
- `isRead` (Boolean, `@default(false)`).
- `createdAt` (DateTime, `@default(now())`), `readAt` (DateTime, Optional).

### 2.8 `Call`
Session records for peer-to-peer WebRTC voice/video calls.
- `id` (String, `@id @default(uuid())`).
- `initiatedById` (String, FK -> `User.id`).
- `recipientId` (String, FK -> `User.id`).
- `callType` (String): `'AUDIO'` or `'VIDEO'`.
- `status` (`CallStatus`, `@default(RINGING)`): `RINGING`, `ACCEPTED`, `REJECTED`, `MISSED`, `ENDED`, `FAILED`.
- `startedAt`, `endedAt` (DateTime, Optional).
- `durationSeconds` (Int, Optional).
- `createdAt` (DateTime, `@default(now())`).

### 2.9 `AuditLog`
System-wide audit trail for sensitive actions and state modifications.
- `id` (String, `@id @default(uuid())`).
- `action` (String): `'ISSUE_CREATED'`, `'ISSUE_ASSIGNED'`, `'STATUS_CHANGED'`, `'PRIORITY_CHANGED'`, `'ISSUE_DELETED'`, `'ISSUE_ESCALATED'`, `'USER_CREATED'` or `'ROLES_CHANGED'`.
- `entityType` (String): e.g. `'ISSUE'`, `'USER'`.
- `entityId` (String): Identifier of the affected record.
- `actorId` (String, Optional, FK -> `User.id`).
- `oldValues`, `newValues` (Json, Optional): State snapshots before and after update.
- `ipAddress`, `userAgent` (String, Optional): Not filled in yet.
- `createdAt` (DateTime, `@default(now())`).

### 2.10 `RoundRobinCursor`
Remembers who received the last automatically assigned issue.
- `id` (String, `@id @default(uuid())`).
- `poolKey` (String, `@unique`): `'global'` is the only pool in use.
- `lastAssigneeId` (String, Optional): User id without a foreign key.
- `updatedAt` (DateTime).

---

## 3. Enums

| Enum | Allowed Values |
| :--- | :--- |
| `Role` | `CITIZEN`, `STAFF`, `SUPERVISOR`, `ADMIN` |
| `UserStatus` | `ONLINE`, `AVAILABLE`, `BUSY`, `ON_TASK`, `ON_BREAK`, `OFFLINE`, `EMERGENCY` |
| `Priority` | `LOW`, `MEDIUM`, `HIGH`, `CRITICAL` |
| `IssueStatus` | `REPORTED`, `RECEIVED`, `ASSIGNED`, `ACCEPTED`, `IN_PROGRESS`, `ESCALATED`, `RESOLVED`, `VERIFIED`, `CLOSED`, `REJECTED` |
| `IssueType` | `ISSUE`, `TASK` |
| `CallStatus` | `RINGING`, `ACCEPTED`, `REJECTED`, `MISSED`, `ENDED`, `FAILED` |

---

## 4. Migrations, Indexes and Delete Rules

There are none yet (`ISSUE-06` in [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md)): no `prisma/migrations` folder, no index apart from the unique constraints (and one that duplicates a unique constraint), and no `onDelete` rule. Deleting an issue therefore removes its attachments, history and notifications explicitly, in one transaction (`BR-ISSUE-08`).
