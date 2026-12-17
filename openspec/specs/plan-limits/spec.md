# plan-limits Specification

## Purpose

TBD - created by archiving change a3-plan-limits. Update Purpose after archive.

## Requirements

### Requirement: Plan limits
The system SHALL provide: plan limits.

#### Scenario: Product cap
- **WHEN** a shop on a plan with `products: N` already has N products and adds one
- **THEN** the add is refused with `limit_reached` (HTTP 422 on the provisioning API, a typed error in the admin)

#### Scenario: Unmanaged shop
- **WHEN** a shop has no softochain row
- **THEN** no limit applies

#### Scenario: Daily AI cap
- **WHEN** AI builds today reach the plan's daily limit
- **THEN** `assertAiAllowed` throws `limit_reached`; the next day it passes again

#### Scenario: Plan change
- **WHEN** the plan is changed to a larger one
- **THEN** the new limits apply immediately and existing data is untouched
