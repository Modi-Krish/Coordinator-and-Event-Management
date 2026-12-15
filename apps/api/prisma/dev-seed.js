#!/usr/bin/env node
/**
 * Development seed — creates a small, realistic org chart so a fresh database
 * can be explored end to end (report an issue as the citizen, watch it
 * round-robin to a coordinator, verify it as the supervisor, …).
 *
 *   npm run seed -w apps/api -- --yes
 *
 * Safe by design (it replaces three older scripts that wiped every table and
 * every Supabase auth user and gave admins a shared, guessable password):
 *   - refuses to run when NODE_ENV=production or RENDER=true;
 *   - does nothing without an explicit --yes, and prints which database and
 *     Supabase project it is about to write to (host names only);
 *   - NEVER deletes anything. It is idempotent: accounts that already exist are
 *     left alone and only missing ones (and missing hierarchy links) are added;
 *   - every new account gets its own random password, printed once at the end
 *     (or set SEED_PASSWORD to use one shared password of at least 8 characters);
 *   - only ever creates @example.com addresses.
 *
 * For a clean slate, reset your DEVELOPMENT database from the Supabase
 * dashboard / `prisma migrate reset` — not from this script.
 */
const path = require('node:path');
const { randomInt } = require('node:crypto');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });

const { PrismaClient } = require('@prisma/client');
const { createClient } = require('@supabase/supabase-js');

// admin → supervisor → faculty → intern → coordinators; the citizen stands alone.
const ACCOUNTS = [
  { email: 'admin@example.com', name: 'Ada Admin', roles: ['ADMIN'], designations: [], manager: null },
  { email: 'supervisor@example.com', name: 'Sam Supervisor', roles: ['SUPERVISOR'], designations: [], manager: 'admin@example.com' },
  { email: 'faculty@example.com', name: 'Fay Faculty', roles: ['STAFF'], designations: ['FACULTY'], manager: 'supervisor@example.com' },
  { email: 'intern@example.com', name: 'Ian Intern', roles: ['STAFF'], designations: ['INTERN'], manager: 'faculty@example.com' },
  { email: 'coordinator1@example.com', name: 'Cora Coordinator', roles: ['STAFF'], designations: ['COORDINATOR'], manager: 'intern@example.com' },
  { email: 'coordinator2@example.com', name: 'Cal Coordinator', roles: ['STAFF'], designations: ['COORDINATOR'], manager: 'intern@example.com' },
  { email: 'coordinator3@example.com', name: 'Cy Coordinator', roles: ['STAFF'], designations: ['COORDINATOR'], manager: 'intern@example.com' },
  { email: 'citizen@example.com', name: 'Cleo Citizen', roles: ['CITIZEN'], designations: ['STUDENT'], manager: null },
];

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function randomPassword() {
  for (;;) {
    let candidate = '';
    for (let i = 0; i < 16; i++) candidate += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
    if (/[A-Z]/.test(candidate) && /[a-z]/.test(candidate) && /\d/.test(candidate)) return candidate;
  }
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '(unparseable)';
  }
}

function refuseIfProduction() {
  if (process.env.NODE_ENV === 'production' || process.env.RENDER === 'true') {
    console.error('Refusing to seed: this looks like a production environment.');
    process.exit(1);
  }
}

async function main() {
  refuseIfProduction();

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const missing = ['DATABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].filter(
    (name) => !process.env[name],
  );
  if (missing.length > 0) {
    console.error(`Missing environment variables: ${missing.join(', ')}`);
    process.exit(1);
  }

  const sharedPassword = process.env.SEED_PASSWORD;
  if (sharedPassword !== undefined && sharedPassword.length < 8) {
    console.error('SEED_PASSWORD must be at least 8 characters.');
    process.exit(1);
  }

  console.log(`Database:  ${hostOf(process.env.DATABASE_URL)}`);
  console.log(`Supabase:  ${hostOf(supabaseUrl)}`);
  console.log(`Accounts:  ${ACCOUNTS.length} (@example.com), existing ones are left untouched`);

  if (!process.argv.includes('--yes')) {
    console.log('\nNothing was changed. Re-run with --yes to create the missing accounts.');
    return;
  }

  const prisma = new PrismaClient();
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const created = [];
  const failed = [];
  const idByEmail = new Map();

  try {
    for (const account of ACCOUNTS) {
      const existing = await prisma.user.findUnique({ where: { email: account.email }, select: { id: true } });
      if (existing) {
        idByEmail.set(account.email, existing.id);
        console.log(`  exists   ${account.email}`);
        continue;
      }

      const password = sharedPassword ?? randomPassword();
      const { data, error } = await supabase.auth.admin.createUser({
        email: account.email,
        password,
        email_confirm: true,
      });
      if (error || !data?.user) {
        const reason = /already (been )?registered|exists/i.test(error?.message ?? '')
          ? 'already in Supabase Auth without a profile — remove it there or sign in with it'
          : (error?.message ?? 'unknown error');
        console.error(`  FAILED   ${account.email}: ${reason}`);
        failed.push(account.email);
        continue;
      }

      try {
        await prisma.user.create({
          data: {
            id: data.user.id,
            email: account.email,
            name: account.name,
            passwordHash: '', // legacy column; Supabase holds the credential
            roles: account.roles,
            designations: account.designations,
          },
        });
      } catch (err) {
        await supabase.auth.admin.deleteUser(data.user.id).catch(() => undefined); // no orphan identity
        console.error(`  FAILED   ${account.email}: ${err.message}`);
        failed.push(account.email);
        continue;
      }

      idByEmail.set(account.email, data.user.id);
      created.push({ email: account.email, roles: account.roles.join('+'), designations: account.designations.join('+'), password });
      console.log(`  created  ${account.email}`);
    }

    for (const account of ACCOUNTS) {
      const managerId = account.manager && idByEmail.get(account.manager);
      const subordinateId = idByEmail.get(account.email);
      if (!managerId || !subordinateId) continue;
      const link = await prisma.userRelationship.findFirst({
        where: { managerUserId: managerId, subordinateUserId: subordinateId },
        select: { id: true },
      });
      if (!link) {
        await prisma.userRelationship.create({
          data: { managerUserId: managerId, subordinateUserId: subordinateId, relationshipType: 'DIRECT_REPORT' },
        });
        console.log(`  linked   ${account.manager} → ${account.email}`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  if (created.length > 0) {
    console.log('\nNew accounts (passwords are shown only now):');
    for (const row of created) {
      const shown = sharedPassword ? '(SEED_PASSWORD)' : row.password;
      console.log(`  ${row.email.padEnd(28)} ${(row.roles + (row.designations ? ' / ' + row.designations : '')).padEnd(28)} ${shown}`);
    }
  } else {
    console.log('\nNo new accounts were needed.');
  }

  if (failed.length > 0) {
    console.error(`\n${failed.length} account(s) failed: ${failed.join(', ')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
