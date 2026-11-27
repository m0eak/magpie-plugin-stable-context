# LobeHub Stable Context

LobeHub Stable Context is a Magpie request-filter plugin. It removes volatile date and Topic Title lines, stabilizes the `available_agents` block, and replaces dynamic `agent_documents_index` blocks with stable guidance. Its request hook records aggregate filter statistics and optional redacted Debug edit logs.

The local statistics and settings service uses the existing plugin data directory. Filter settings and Debug data remain under `session-date-filter/`; statistics retain their established storage location. The plugin id, package/page title, storage directory, and `sessionDateFilterPort` option remain compatible. The default service port remains `3479`.

The page shows aggregate totals and per-filter counts, provides the existing filter controls, and previews redacted Debug logs. It does not capture or store raw request bodies.

Run `npm test` from this directory to run the Stable Context checks. To build the package, run `npm pack`.
