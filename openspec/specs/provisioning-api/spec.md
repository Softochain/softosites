# provisioning-api Specification

## Purpose

TBD - created by archiving change a5-provisioning-api. Update Purpose after archive.

## Requirements

### Requirement: Signed requests only
The system SHALL provide: signed requests only.

#### Scenario: Contract test vector
- **WHEN** the signature of the contract's test vector is computed
- **THEN** it equals `014c74e9620b3a3f182da8bf99deca9f7310b0ba8d267a47cc462ecf30b43406`

#### Scenario: Bad, stale or replayed
- **WHEN** the signature is wrong, the timestamp is more than 300 s off, or the nonce was seen
- **THEN** 401 with code `bad_signature`, `stale_timestamp` or `replayed_nonce` and no detail

### Requirement: Idempotent writes
The system SHALL provide: idempotent writes.

#### Scenario: Repeat with the same key
- **WHEN** a POST is repeated with the same `Idempotency-Key`
- **THEN** the first response (status and body) is returned and nothing is created twice

#### Scenario: Missing key
- **WHEN** a POST or DELETE has no `Idempotency-Key`
- **THEN** 400 `validation_failed`

### Requirement: Lifecycle over HTTP
The system SHALL provide: lifecycle over http.

#### Scenario: Create → activate → suspend → unsuspend → terminate
- **WHEN** each call is made with a valid signature
- **THEN** the shop object's `status` follows trial → active → suspended → active → deleted

#### Scenario: Unknown shop
- **WHEN** the shop id is unknown
- **THEN** 404 `not_found`

#### Scenario: Delete only previews
- **WHEN** DELETE is called on an active shop
- **THEN** 409 `conflict`
