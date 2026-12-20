# Integration

- Import `buildSystemPrompt({ tools: ToolDescriptor[] })`, `parseProgram(text, { streaming?: boolean })`, `evaluate`, `queryKey` from `src/openui`.
- `const program = await evaluate(text, { tools: [descriptor], mode, queryRunner, seed: { [queryKey(query)]: result } })`.
- `tools` accepts descriptors or tool IDs (`provider + endpoint`). No implicit tools. Query arguments include Monid wrappers. Access QueryResult.data directly as q, e.g. q.rows.
- `seed`, `signal`, `replay` and `streaming` are optional. Only seeds resolve during streaming. Runner must enforce confirmation, preview and spend policy.
- `parseProgram` returns ParsedProgram synchronously. evaluate accepts text or ParsedProgram. Both throw OpenUIError for invalid programs.
- EvaluatedProgram has root (ElementNode or null), queries (Query[]), dataSources (tool, fetchedAt, fromCache, receipt?), isLoading and replay.
- Import `OpenUIScreen`, `OpenUITile`, `toWidgetSpec`, type `WidgetSpec` from `src/render`.
- `<OpenUIScreen program={program} onIntent={handleIntent} />`. Optional isLoading, error (string) and appActions (ReactNode for the second ActionPanel.Section).
- `const spec = toWidgetSpec(program)`. JSON-safe WidgetSpec has kind, items, replay, isLoading. `<OpenUITile spec={spec} actions={panel} />` accepts optional isLoading and error (string).
- `root = List("Matches", @Each(q.rows, "r", Item(r.title, r.subtitle, "Globe", [], null, [Open(r.url)])), [Pin()], tile)`
- `q = Query("provider/search", {body: {query: "parks"}}, {})`
- `tile = Tile("List", @Each(q.rows, "r", Entry(r.title, r.subtitle, r.url, r.url)))`
- Other roots are Detail(title, markdown, metadata?, actions?, tile?), Grid(title, items, actions?, tile?), Form(title, fields, actions). See library.ts for all signatures.
