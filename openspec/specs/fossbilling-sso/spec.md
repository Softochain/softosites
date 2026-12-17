# fossbilling-sso Specification

## Purpose

TBD - created by archiving change a4-fossbilling-sso. Update Purpose after archive.

## Requirements

### Requirement: One-time signed SSO link
The system SHALL provide: one-time signed sso link.

#### Scenario: Valid token
- **WHEN** a correctly signed, unexpired, unused token for an existing shop is opened
- **THEN** the response is a 302 to `next` with a session cookie, and the session's active shop is that shop

#### Scenario: Second use
- **WHEN** the same token is opened again
- **THEN** it is refused (401) and no cookie is set

#### Scenario: Tampered, expired or wrong lifetime
- **WHEN** the signature does not match, `exp` has passed, or `exp - iat` is not 60
- **THEN** it is refused (401) without detail

#### Scenario: Open redirect
- **WHEN** `next` is absolute, protocol-relative or outside `/admin` and `/builder/<slug>`
- **THEN** it is replaced by `/admin`

#### Scenario: New user
- **WHEN** the token's email has no account
- **THEN** an account is created and made owner of the shop, and no extra shop is created
