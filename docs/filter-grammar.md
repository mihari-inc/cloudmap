# Filter grammar

Views, the resource list and the map share one small boolean filter language.
It is implemented once in `@mihari/cloudmap` (`parseFilter`, `printFilter`,
`compileFilter`, `evalFilter`, `matchFilter`) and mirrored by hosts that
compile the same AST to a database query. Its semantics follow the Live Tail
query language — the same operators, the same case-insensitive comparisons —
so a filter that reads naturally in a log view reads the same way on a map.

```ts
import { parseFilter, compileFilter, matchFilter } from '@mihari/cloudmap';

const result = parseFilter('type=ec2 AND (env=prod OR env=staging)');
if (!result.ok) console.error(result.error.message, 'at offset', result.error.position);

const isProdCompute = compileFilter('kind=instance AND tag:env=prod AND NOT exposure=public');
snapshot.resources.filter(isProdCompute);

matchFilter('name=~^web-\\d+$ port>=8080', resource); // true | false, throws E_FILTER_SYNTAX on bad text
```

## Syntax

```
expression := or
or         := and ( OR and )*
and        := not ( AND? not )*            -- two terms side by side are ANDed
not        := NOT not | primary
primary    := '(' or ')' | term
term       := field op value               -- type=ec2, port>=8080, name=~^web
            | 'tag:' key op value          -- tag:env=prod, tag:app.kubernetes.io/name=web
            | word                         -- prod        (text search)
            | quoted                       -- "connection reset"
op         := '=' | '!=' | ':' | '=~' | '>' | '>=' | '<' | '<='
```

* **Keywords** `AND`, `OR`, `NOT` are case-insensitive and reserved: they cannot
  be used as bare field names.
* **Precedence**: `NOT` binds tighter than `AND`, which binds tighter than `OR`.
  `a=1 OR b=2 AND c=3` is `a=1 OR (b=2 AND c=3)`; `NOT a=1 AND b=2` is
  `(NOT a=1) AND b=2`. Parentheses group.
* **Juxtaposition is AND**: `type=ec2 env=prod` equals `type=ec2 AND env=prod`,
  exactly like a row of Live Tail chips.
* **Values** run to the next whitespace or parenthesis, so `nativeId=arn:aws:ec2:eu-west-1:123456789012:instance/i-1`
  needs no quotes. Quote with `"…"` or `'…'` when a value contains spaces, quotes
  or parentheses; inside quotes `\"` and `\\` are the only escapes.
  Whitespace around the operator is allowed (`name = "web 1"`).
* **Fields** are bare words: letters, digits and `_ . - /`. A field may not contain
  an operator character or start with one.
* `tag:<key>` addresses one tag; `tag:<value>` with no operator after the key is a
  substring search over every `key=value` pair (`tag:shop` finds a tag whose key
  or value contains `shop`).
* `=~` values must compile as a JavaScript regular expression, otherwise parsing
  fails at the value's offset. Patterns are matched case-insensitively and are
  bounded: at most 200 characters, and a repeated group whose body itself
  repeats or alternates (`(a+)+`, `(a|aa)*`) is rejected — such a pattern can
  backtrack exponentially, and JavaScript cannot time a match out. A rejected
  pattern is a parse error; in a hand-built AST it simply never matches.
* The empty expression matches everything.

### Errors

`parseFilter` never throws. A malformed expression yields
`{ ok: false, error: { message, position, input } }` where `position` is the
0-based offset of the problem:

| Input | Position | Message |
|---|---|---|
| `type=` | 5 | expected a value after "=" |
| `=ec2` | 0 | unexpected operator "="; a field name must come first |
| `(a=1` | 4 | expected ")" to close the group |
| `a=1)` | 3 | unexpected ")" |
| `a=1 AND` | 7 | expected an expression |
| `"unterminated` | 0 | unterminated quoted value |
| `name=~"["` | 6 | invalid regular expression: … |
| `name=~"(a+)+"` | 6 | regular expression is too complex: … |

`parseFilterOrThrow` and `compileFilter(text)` throw a `CloudmapError` with
`code === 'E_FILTER_SYNTAX'` and the same `position` and `input`.

## AST

```ts
type FilterNode =
  | { type: 'all' }                                            // empty expression, root only
  | { type: 'term'; field: string; op: FilterOp; value: string } // field may be `tag:<key>`
  | { type: 'text'; value: string }                            // bare word / quoted string
  | { type: 'not'; operand: FilterNode }
  | { type: 'and'; operands: FilterNode[] }                    // ≥ 2 operands, flattened
  | { type: 'or'; operands: FilterNode[] };                    // ≥ 2 operands, flattened
```

`printFilter(ast)` renders an AST back to text, quoting values that would not
read back unchanged; `parseFilter(printFilter(ast))` yields an equal AST for
every canonical tree (property-tested with fast-check). Nodes carry no
positions, so ASTs compare structurally.

## Evaluation

`compileFilter(filter, ctx?)` turns text or an AST into a predicate over a
`Resource`; `evalFilter(ast, resource, ctx?)` and `matchFilter(filter, resource, ctx?)`
are one-shot conveniences.

### Operators

| Operator | Meaning |
|---|---|
| `=` / `!=` | equal / not equal, case-insensitive |
| `:` | contains, case-insensitive |
| `=~` | regular expression (`i` flag) |
| `>` `>=` `<` `<=` | numeric when both sides parse as numbers, otherwise lexicographic (ISO-8601 dates compare correctly) |

Rules shared with Live Tail:

* A field the resource does not have satisfies only `!=`.
* Multi-valued fields (`ip`, `aka`, `port`, `dns`, `tags`) match when **any**
  value matches; `!=` is the negation of `=`.
* A bare word or quoted string searches, case-insensitively, across id, urn,
  native id, akas, provider, type, kind, category, service, name, account,
  region, zone, state, exposure, IPs, DNS names and every `key=value` tag.

### Fields

| Field | Aliases | Reads |
|---|---|---|
| `id` | | engine id |
| `urn` | | `cm:<provider>:<account>:<region>:<type>:<local>` |
| `native_id` | `nativeId`, `arn` | ARN, ARM id, GCP resource name, Kubernetes uid, `tf:<address>` |
| `aka` | `akas`, `alias` | every alias (instance id, ENI id, IPs, DNS names, providerID …) |
| `provider` | | `aws` `azure` `gcp` `kubernetes` `terraform` |
| `type` | | provider-native type **or** service short name **or** kind — `type=ec2`, `type=AWS::EC2::Instance` and `type=instance` all match an EC2 instance |
| `kind`, `category`, `service`, `name`, `state`, `exposure`, `source` | | the normalised field of the same name |
| `account` | | account, subscription, project or cluster uid |
| `region` | | region |
| `zone` | `az` | placement zone, then scope zone |
| `parent` | `parentId`, `parent_id` | id of the containing resource |
| `ip` | `ips` | private and public IPs |
| `private_ip`, `public_ip` | `privateIp`, `publicIp` | one family of IPs |
| `dns` | `dnsName`, `hostname` | DNS names |
| `port` | `ports` | listening ports (numeric) |
| `vpc` | `network`, `vnet` | id of the network the resource is placed in |
| `subnet` | | id of the subnet the resource is placed in |
| `cpu`, `memory`, `storage` | `vcpu`; `mem`; `disk` | size facts (numeric) |
| `cost` | `monthly`, `price` | monthly estimate (numeric) |
| `created` | `createdAt`, `created_at` | creation timestamp |
| `tags` | `tag` | every tag as `key=value` |
| `tag:<key>` | | one tag; the key is matched exactly first, then case-insensitively |
| anything else | | a tag of that name — `env=prod` is `tag:env=prod` |

Field names are case-insensitive. The full table is exported as `FILTER_FIELDS`
(for autocomplete) and `canonicalFilterField(name)` resolves aliases.

### Host-resolved fields

Facts a resource does not carry itself — security-group membership, an
overlay's status, anything joined from another table — can be answered by the
host through `FilterContext.resolveField(field, resource)`. It runs before the
built-in readers and wins whenever it returns an array:

```ts
const ctx = { resolveField: (field, r) => (field === 'sg' ? securityGroupsOf(r) : undefined) };
compileFilter('sg=sg-0123456789abcdef0 AND kind=instance', ctx);
```

Servers that compile the AST to SQL should reject fields outside `FILTER_FIELDS`
(plus `tag:*` and their own host fields) at parse time rather than fall back to
a tag lookup, and must bind every value as a parameter — the grammar accepts
arbitrary user text.

## Known limitations

* `and`, `or` and `not` cannot be field names (`not=x` is a syntax error).
* Keys with spaces or operator characters cannot be written after `tag:`; use
  `tags:"my key=value"` for a substring match instead.
* `=~` accepts any JavaScript regular expression; hosts evaluating untrusted
  filters server-side should bound execution time or restrict the pattern.
