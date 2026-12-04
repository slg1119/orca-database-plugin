# Redis and MongoDB support design

## Boundary

SQL remains on the existing `Driver`, `SessionManager`, SQL protocol, SQL console, and table tab. Redis and MongoDB use separate driver contracts and `nosql.*` protocol requests. This keeps SQL statement parsing, transactions, metadata, and result buffering unchanged.

NoSQL requests receive the shared `ConnectionConfig`. The worker resolves local credentials through the existing credential store and acquires the existing SSH tunnel for the lifetime of each request. NoSQL sessions are short lived and closed after each operation; cursors are represented by explicit page cursors, not by a connection kept open in the editor.

## Shared connection data

`DriverId` adds `redis` and `mongodb`. Redis stores its logical database index in shared settings. MongoDB stores `authSource` and an optional credential-free connection string in shared settings; host/port remains the default and the only mode that supports SSH tunneling. User names remain in local storage and passwords remain in the existing secret store. The worker rejects or strips credentials embedded in a MongoDB URI before it can cross the workspace boundary.

TLS settings reuse the existing four modes and CA file. Redis maps them to the Redis client's TLS options. MongoDB maps them to the official client's TLS options. `mongodb+srv://` uses the driver's SRV discovery and cannot use an SSH tunnel.

## Driver contracts and worker requests

The Redis contract exposes keyspace discovery, cursor-based `SCAN`, key inspection, and one-command execution. `SCAN` is always used for browsing; keys are grouped by colon-separated path segments in the editor. Values use type-specific reads with bounded pages. The MongoDB contract exposes database and collection discovery, indexes, count, paged find, and a small parsed shell statement set.

The `nosql.redis.*` and `nosql.mongo.*` requests are independent from `meta.*`, `table.*`, and `query.*`. All paging inputs are validated and bounded in the worker. Redis command text is tokenized with quoted argument support and never passed through a shell. The Mongo console accepts only a fixed grammar and parses arguments with BSON EJSON; it never evaluates JavaScript.

Redis writes and Mongo writes are rejected on read-only connections. Redis writes and Mongo write/drop operations require a UI confirmation and a second worker-side confirmation flag. Unknown Redis commands are treated as writes; unsupported Mongo statements fail closed.

## Editor integration

The existing workspace shell remains the container for explorer, tabs, inspector, palette, and status. Redis explorer nodes represent logical databases and grouped keys. Mongo nodes represent databases, collections/views, and indexes. Dedicated key, collection, and NoSQL console tabs reuse the existing `Grid` for tabular values and Mongo documents; JSON values remain available in the inspector. Collection exports use the shared export dialog and existing file-save flow.

The connection form shows driver-specific controls and hides schema-only controls for NoSQL drivers. Recent Redis commands and Mongo statements use the same per-connection history storage and palette entry points as SQL consoles.

## Dependencies and build constraints

`ioredis` and the official `mongodb` driver are bundled into lazy worker chunks. Optional MongoDB compression, authentication, and encryption add-ons (`@mongodb-js/zstd`, `kerberos`, `mongodb-client-encryption`, and `snappy`) stay external and are not installed as runtime dependencies. The package lock and built worker are checked for native modules, executables, archives, WASM, and fonts before validation.

## Verification

Pure helper tests cover Redis command tokenization and danger checks, Redis key grouping and type mapping, Mongo statement parsing, and BSON EJSON values. Driver tests use fakes for cursor paging and safety decisions. Gated integration tests use Redis 7 on port 56379 and MongoDB 7 on port 57017. Existing SQL tests remain the regression boundary.
