# shop-lifecycle Specification

## Purpose

TBD - created by archiving change a1-shop-status. Update Purpose after archive.

## Requirements

### Requirement: Shops have a lifecycle status
The system SHALL keep, per provisioned shop, a status of `trial`, `active`, `suspended`, `expired` or `deleted`, a plan, and `trial_ends_at` for trials.

#### Scenario: A preview is created in trial
- **WHEN** a preview shop is created with `trial_hours` 24
- **THEN** its status is `trial` and `trial_ends_at` is 24 hours from now

#### Scenario: Activate, suspend, unsuspend
- **WHEN** a trial shop is activated with a plan
- **THEN** its status is `active`; **WHEN** suspended, `suspended`; **WHEN** unsuspended, `active` again

#### Scenario: Terminate is soft
- **WHEN** a shop is terminated
- **THEN** its status is `deleted`, its data is kept and `purge_after` is 30 days away

### Requirement: The storefront refuses shops that are not live
The storefront SHALL answer 403 with a reason for suspended, expired, deleted or lapsed-trial shops and serve normally for trial and active shops.

#### Scenario: Suspended shop
- **WHEN** a request resolves to a suspended shop
- **THEN** the storefront API answers 403 with reason `shop_suspended` and the template shows the renew page

#### Scenario: Lapsed trial without a sweeper run
- **WHEN** `trial_ends_at` has passed but the sweeper has not run
- **THEN** the storefront still refuses with reason `shop_expired`

### Requirement: Expiry sweeper
The system SHALL mark trials whose `trial_ends_at` has passed as `expired`.

#### Scenario: Sweep
- **WHEN** the sweeper runs after a trial ended
- **THEN** that shop is `expired` and active shops are untouched
