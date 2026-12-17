# tls-ask Specification

## Purpose

TBD - created by archiving change a6-tls-ask. Update Purpose after archive.

## Requirements

### Requirement: Certificates only for known hosts
The system SHALL provide: certificates only for known hosts.

#### Scenario: Shop subdomain
- **WHEN** Caddy asks for `p10234.<ROOT_DOMAIN>` and that shop exists and is not deleted
- **THEN** 200

#### Scenario: Verified custom domain
- **WHEN** Caddy asks for a custom domain whose DNS check passed
- **THEN** 200; for an unverified one, 404

#### Scenario: Unknown, deleted, deeper or foreign host
- **WHEN** the host is unknown, belongs to a deleted shop, is `a.b.<ROOT_DOMAIN>`, or is outside the root
- **THEN** 404

#### Scenario: Ask token
- **WHEN** `TLS_ASK_TOKEN` is set and the request lacks the right `token`
- **THEN** 401
