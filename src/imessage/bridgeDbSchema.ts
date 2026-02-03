import type Database from "better-sqlite3"

export type IBridgeDb = Database.Database

export function migrateBridgeDb(db: IBridgeDb): void {
  db.exec(`
    create table if not exists users (
      phone_e164 text primary key,
      email text not null,
      display_name text not null,
      enabled integer not null,
      created_at integer not null,
      updated_at integer not null
    );

    create table if not exists auth_codes (
      phone_e164 text primary key,
      code_hash text not null,
      code_salt text not null,
      issued_at integer not null,
      expires_at integer not null,
      last_sent_at integer not null,
      attempt_count integer not null
    );

    create table if not exists auth_email_attempts (
      phone_e164 text primary key,
      last_attempt_at integer not null
    );

    create table if not exists sessions (
      phone_e164 text primary key,
      session_expires_at integer not null,
      last_auth_at integer not null
    );

    create table if not exists cursors (
      name text primary key,
      value text not null
    );
  `)
}
