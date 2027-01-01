# @ottili/foundation-core

Ottili Foundation v2 package, stage **D0**.

Runtime support (declared): `B / N / S / T` (B/N/S/T).
Runtime support proven by the D0 packed-consumer harness: `N, S`.

Public subpaths: `.`, `./policy`, `./registry`, `./merge`, `./i18n`, `./commands`, `./context`, `./customization`, `./navigation`, `./observability`, `./settings`.

D0 contains no domain logic and no service behavior. It fixes the package identity,
export surface and dependency edges so consumers can be tested against real artifacts.
