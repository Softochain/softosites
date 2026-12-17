# shop-slug Specification

## Purpose

TBD - created by archiving change a2-project-slug. Update Purpose after archive.

## Requirements

### Requirement: Preview slug is the project number
The system SHALL provide: preview slug is the project number.

#### Scenario: Preview
- **WHEN** a preview shop is created for project 10234
- **THEN** its slug is `p10234` and its subdomain URL is `<scheme>://p10234.<ROOT_DOMAIN>`

#### Scenario: Same project twice
- **WHEN** a second shop is created for project 10234
- **THEN** it is refused as a conflict

### Requirement: Chosen slug on activation
The system SHALL provide: chosen slug on activation.

#### Scenario: Valid free name
- **WHEN** a shop is activated with slug `rongbazar`
- **THEN** its slug becomes `rongbazar` and `live_url` uses it

#### Scenario: Reserved or taken name
- **WHEN** the slug is `admin`, malformed, or belongs to another shop
- **THEN** activation fails with a validation or conflict error and nothing changes
