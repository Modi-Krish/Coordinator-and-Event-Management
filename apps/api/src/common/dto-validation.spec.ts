import { describe, expect, it } from 'vitest';
import { BadRequestException, type Type } from '@nestjs/common';
import { createValidationPipe } from '../app.config';
import { LoginDto } from '../auth/dto/login.dto';
import { RegisterDto } from '../auth/dto/register.dto';
import { InitiateCallDto, UpdateCallStatusDto } from '../calls/dto/calls.dto';
import {
  AssignIssueDto,
  ListIssuesQueryDto,
  UpdatePriorityDto,
  UpdateStatusDto,
} from '../issues/dto/issue-actions.dto';
import { CreateTaskDto, ReportIssueDto } from '../issues/dto/report-issue.dto';
import { CreateUserDto, SetLocationSharingDto, UpdateRolesDto } from '../users/dto/users.dto';
import { stripControlChars } from './transforms';

const UUID = '3f2b8c1e-5d4a-4e7b-9a10-1c2d3e4f5a6b';

type Outcome<T> = { ok: true; value: T } | { ok: false; messages: string[] };

/** Runs a payload through the SAME pipe the API uses globally. */
async function run<T extends object>(
  metatype: Type<T>,
  body: unknown,
  type: 'body' | 'query' = 'body',
): Promise<Outcome<T>> {
  try {
    const value = (await createValidationPipe().transform(body, { type, metatype })) as T;
    return { ok: true, value };
  } catch (err) {
    if (err instanceof BadRequestException) {
      const response = err.getResponse() as { message: string[] | string };
      return { ok: false, messages: Array.isArray(response.message) ? response.message : [response.message] };
    }
    throw err;
  }
}

const valid = async <T extends object>(metatype: Type<T>, body: unknown, type: 'body' | 'query' = 'body') => {
  const result = await run(metatype, body, type);
  if (!result.ok) throw new Error(`expected valid but got: ${result.messages.join(' | ')}`);
  return result.value;
};

const invalid = async <T extends object>(metatype: Type<T>, body: unknown, type: 'body' | 'query' = 'body') => {
  const result = await run(metatype, body, type);
  if (result.ok) throw new Error(`expected invalid but got: ${JSON.stringify(result.value)}`);
  return result.messages.join(' | ');
};

describe('ReportIssueDto (POST /issues)', () => {
  it('accepts the payload the web report form sends', async () => {
    const dto = await valid(ReportIssueDto, {
      title: 'Broken street light',
      description: 'Pole 14 is dark',
      category: 'LIGHTING',
      priority: 'HIGH',
      locationLat: 12.9716,
      locationLng: 77.5946,
      address: 'MG Road',
    });
    expect(dto.title).toBe('Broken street light');
    expect(dto.priority).toBe('HIGH');
  });

  it('requires a title, and a blank/whitespace one counts as missing', async () => {
    expect(await invalid(ReportIssueDto, {})).toContain('title');
    expect(await invalid(ReportIssueDto, { title: '   ' })).toContain('title');
    expect(await invalid(ReportIssueDto, { title: 42 })).toContain('title');
  });

  it('caps field lengths', async () => {
    expect(await invalid(ReportIssueDto, { title: 'x'.repeat(201) })).toContain('title');
    expect(await invalid(ReportIssueDto, { title: 'ok', description: 'x'.repeat(5001) })).toContain('description');
    expect(await invalid(ReportIssueDto, { title: 'ok', address: 'x'.repeat(501) })).toContain('address');
  });

  it('trims text and strips control characters', async () => {
    const dto = await valid(ReportIssueDto, { title: '  Leak\u0000\u0007 here \u007f ', description: 'line1\nline2\tend' });
    expect(dto.title).toBe('Leak here');
    expect(dto.description).toBe('line1\nline2\tend'); // newline + tab are legitimate
  });

  it('treats blank optional fields (as the web forms send them) as absent instead of failing', async () => {
    const dto = await valid(ReportIssueDto, {
      title: 'Task',
      description: '',
      category: '  ',
      priority: '',
      assignedToId: '',
      deadline: '',
      address: '',
    });
    expect(dto.description).toBeUndefined();
    expect(dto.priority).toBeUndefined();
    expect(dto.assignedToId).toBeUndefined();
    expect(dto.deadline).toBeUndefined();
  });

  it('rejects an unknown priority instead of letting Prisma throw a 500', async () => {
    expect(await invalid(ReportIssueDto, { title: 't', priority: 'URGENT' })).toContain('priority');
  });

  it('rejects out-of-range or non-finite coordinates', async () => {
    for (const body of [
      { title: 't', locationLat: 91 },
      { title: 't', locationLat: -91 },
      { title: 't', locationLng: 181 },
      { title: 't', locationLat: NaN },
      { title: 't', locationLng: Infinity },
      { title: 't', locationLat: '12.9' },
    ]) {
      await invalid(ReportIssueDto, body);
    }
  });

  it('accepts the exact coordinate boundaries', async () => {
    await valid(ReportIssueDto, { title: 't', locationLat: 90, locationLng: -180 });
  });

  it('assignedToId must be a UUID', async () => {
    expect(await invalid(ReportIssueDto, { title: 't', assignedToId: 'not-a-uuid' })).toContain('assignedToId');
    expect((await valid(ReportIssueDto, { title: 't', assignedToId: UUID })).assignedToId).toBe(UUID);
  });

  describe('deadline', () => {
    it.each([
      '2026-12-31T10:30', // <input type="datetime-local"> (no seconds, no zone)
      '2026-12-31T10:30:00',
      '2026-12-31T10:30:00Z',
      '2026-12-31T10:30:00.000+05:30',
      '2026-12-31',
    ])('accepts %s', async (deadline) => {
      expect((await valid(CreateTaskDto, { title: 't', deadline })).deadline).toBe(deadline);
    });

    it.each(['tomorrow', '2026-13-45', '31/12/2026', '2026-02-30T10:00:00Z', '12345'])('rejects %s', async (deadline) => {
      expect(await invalid(CreateTaskDto, { title: 't', deadline })).toContain('deadline');
    });
  });

  describe('mass assignment', () => {
    it('drops fields a citizen must not control (type, restrictToRole, location hierarchy, ids, status)', async () => {
      const dto = await valid(ReportIssueDto, {
        title: 'x',
        type: 'TASK',
        restrictToRole: 'ADMIN',
        status: 'CLOSED',
        reportedById: UUID,
        cityId: UUID,
        wardId: UUID,
        departmentId: '',
        id: UUID,
      });
      const keys = Object.keys(dto);
      for (const forbidden of ['type', 'restrictToRole', 'status', 'reportedById', 'cityId', 'wardId', 'departmentId', 'id']) {
        expect(keys).not.toContain(forbidden);
      }
    });

    it('still lets task creation choose a role restriction — but only a real role', async () => {
      expect((await valid(CreateTaskDto, { title: 't', restrictToRole: 'SUPERVISOR' })).restrictToRole).toBe('SUPERVISOR');
      expect(await invalid(CreateTaskDto, { title: 't', restrictToRole: 'ROOT' })).toContain('restrictToRole');
    });
  });
});

describe('issue action DTOs', () => {
  it('UpdateStatusDto: a real IssueStatus is required (was a 500)', async () => {
    expect(await invalid(UpdateStatusDto, { status: 'FOO' })).toContain('status');
    expect(await invalid(UpdateStatusDto, {})).toContain('status');
    expect(await invalid(UpdateStatusDto, { status: 'resolved' })).toContain('status'); // case-sensitive
    expect((await valid(UpdateStatusDto, { status: 'RESOLVED', remarks: ' done ' })).remarks).toBe('done');
    expect(await invalid(UpdateStatusDto, { status: 'RESOLVED', remarks: 'x'.repeat(1001) })).toContain('remarks');
  });

  it('AssignIssueDto: assigneeId must be a UUID', async () => {
    expect(await invalid(AssignIssueDto, {})).toContain('assigneeId');
    expect(await invalid(AssignIssueDto, { assigneeId: 'abc' })).toContain('assigneeId');
    await valid(AssignIssueDto, { assigneeId: UUID });
  });

  it('UpdatePriorityDto: a real priority is required', async () => {
    expect(await invalid(UpdatePriorityDto, { priority: 'SUPER' })).toContain('priority');
    await valid(UpdatePriorityDto, { priority: 'CRITICAL' });
  });

  it('ListIssuesQueryDto: type must be ISSUE or TASK (was a 500), blank means all', async () => {
    expect(await invalid(ListIssuesQueryDto, { type: 'foo' }, 'query')).toContain('type');
    expect((await valid(ListIssuesQueryDto, { type: 'TASK' }, 'query')).type).toBe('TASK');
    expect((await valid(ListIssuesQueryDto, { type: '' }, 'query')).type).toBeUndefined();
    expect((await valid(ListIssuesQueryDto, {}, 'query')).type).toBeUndefined();
  });
});

describe('auth DTOs', () => {
  it('RegisterDto normalises the email so duplicates cannot differ by case or spaces', async () => {
    const dto = await valid(RegisterDto, { email: '  Jane.Doe@Example.COM ', password: 'Sup3rSecret!', name: ' Jane ' });
    expect(dto.email).toBe('jane.doe@example.com');
    expect(dto.name).toBe('Jane');
  });

  it('RegisterDto enforces the password policy for NEW passwords', async () => {
    expect(await invalid(RegisterDto, { email: 'a@b.co', password: 'short', name: 'A' })).toContain('password');
    expect(await invalid(RegisterDto, { email: 'a@b.co', password: 'x'.repeat(73), name: 'A' })).toContain('password');
    expect(await invalid(RegisterDto, { email: 'not-an-email', password: 'longenough1', name: 'A' })).toContain('email');
    expect(await invalid(RegisterDto, { email: 'a@b.co', password: 'longenough1', name: '' })).toContain('name');
    expect(await invalid(RegisterDto, { email: 'a@b.co', password: 12345678, name: 'A' })).toContain('password');
  });

  it('LoginDto has NO strength policy, so older accounts can still sign in', async () => {
    await valid(LoginDto, { email: 'a@b.co', password: 'x' });
    expect(await invalid(LoginDto, { email: 'a@b.co', password: '' })).toContain('password');
    expect(await invalid(LoginDto, { email: 'a@b.co' })).toContain('password');
    expect(await invalid(LoginDto, { email: 'a@b.co', password: 'x'.repeat(129) })).toContain('password');
  });

  it('never echoes a submitted password back in the error', async () => {
    const result = await run(RegisterDto, { email: 'nope', password: 'my-secret-pw', name: 'A' });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('my-secret-pw');
  });

  it('does not accept role/roles injected at registration', async () => {
    const dto = await valid(RegisterDto, {
      email: 'a@b.co',
      password: 'longenough1',
      name: 'A',
      roles: ['ADMIN'],
      role: 'ADMIN',
      designations: ['MANAGER'],
    });
    expect(Object.keys(dto)).not.toContain('roles');
    expect(Object.keys(dto)).not.toContain('role');
    expect(Object.keys(dto)).not.toContain('designations');
  });
});

describe('user administration DTOs', () => {
  it('CreateUserDto accepts what the Team page sends today (blank optional strings, extra keys)', async () => {
    const dto = await valid(CreateUserDto, {
      name: 'New Coordinator',
      email: 'New@Example.com',
      role: 'STAFF',
      departmentId: '',
      reportingManagerId: '',
    });
    expect(dto.email).toBe('new@example.com');
    expect(dto.role).toBe('STAFF');
    expect(dto.reportingManagerId).toBeUndefined();
    expect(Object.keys(dto)).not.toContain('departmentId');
  });

  it('CreateUserDto upper-cases designations and rejects unknown ones', async () => {
    expect((await valid(CreateUserDto, { name: 'A', email: 'a@b.co', designations: ['coordinator', ' intern '] })).designations).toEqual([
      'COORDINATOR',
      'INTERN',
    ]);
    expect(await invalid(CreateUserDto, { name: 'A', email: 'a@b.co', designations: ['GOD'] })).toContain('designations');
    expect(await invalid(CreateUserDto, { name: 'A', email: 'a@b.co', designations: ['INTERN', 'INTERN'] })).toContain('designations');
  });

  it('CreateUserDto rejects unknown or duplicate roles', async () => {
    expect(await invalid(CreateUserDto, { name: 'A', email: 'a@b.co', roles: ['ROOT'] })).toContain('roles');
    expect(await invalid(CreateUserDto, { name: 'A', email: 'a@b.co', roles: [] })).toContain('roles');
    expect(await invalid(CreateUserDto, { name: 'A', email: 'a@b.co', roles: ['STAFF', 'STAFF'] })).toContain('roles');
    expect(await invalid(CreateUserDto, { name: 'A', email: 'a@b.co', role: 'SUPERUSER' })).toContain('role');
  });

  it('CreateUserDto ignores a client-supplied password or passwordHash', async () => {
    const dto = await valid(CreateUserDto, { name: 'A', email: 'a@b.co', password: 'hunter2', passwordHash: 'x' });
    expect(Object.keys(dto)).not.toContain('password');
    expect(Object.keys(dto)).not.toContain('passwordHash');
  });

  it('UpdateRolesDto validates roles and designations', async () => {
    await valid(UpdateRolesDto, { roles: ['STAFF'], designations: ['faculty'] });
    expect(await invalid(UpdateRolesDto, { roles: ['STAFF', 'WIZARD'] })).toContain('roles');
    expect(await invalid(UpdateRolesDto, { designations: ['KING'] })).toContain('designations');
    expect(await invalid(UpdateRolesDto, { roles: 'ADMIN' })).toContain('roles');
  });

  it('SetLocationSharingDto needs a real boolean', async () => {
    await valid(SetLocationSharingDto, { enabled: false });
    expect(await invalid(SetLocationSharingDto, { enabled: 'false' })).toContain('enabled');
    expect(await invalid(SetLocationSharingDto, {})).toContain('enabled');
  });
});

describe('call DTOs', () => {
  it('InitiateCallDto needs a UUID recipient and a known call type (case-insensitive)', async () => {
    expect((await valid(InitiateCallDto, { recipientId: UUID, callType: 'video' })).callType).toBe('VIDEO');
    expect(await invalid(InitiateCallDto, { recipientId: 'bob', callType: 'AUDIO' })).toContain('recipientId');
    expect(await invalid(InitiateCallDto, { recipientId: UUID, callType: 'HOLOGRAM' })).toContain('callType');
  });

  it('UpdateCallStatusDto needs a real CallStatus', async () => {
    await valid(UpdateCallStatusDto, { status: 'ENDED' });
    expect(await invalid(UpdateCallStatusDto, { status: 'EXPLODED' })).toContain('status');
  });
});

describe('stripControlChars', () => {
  it('keeps printable text, tabs and newlines; removes NUL, BEL, ESC and DEL', () => {
    expect(stripControlChars('a\u0000b\u0007c\u001bd\u007fe\tf\ng')).toBe('abcde\tf\ng');
  });

  it('keeps non-ASCII text intact (names, addresses)', () => {
    expect(stripControlChars('Zoë Müller — 東京 🚧')).toBe('Zoë Müller — 東京 🚧');
  });
});
