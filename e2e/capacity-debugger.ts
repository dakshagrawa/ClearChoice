import ts from 'typescript';

// Parse the built worker, never assume minifier aliases. Unsupported shapes fail closed.
export function resolveCapacityDebugger(source: string) {
  const fail = (): never => { throw Error('Capacity diagnostic worker structure missing or ambiguous'); };
  const marker = 'Review history capacity exceeded';
  if (source.split(marker).length !== 2) fail();
  const file = ts.createSourceFile('worker.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const methods: ts.MethodDeclaration[] = [];
  const markers: ts.StringLiteral[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isMethodDeclaration(node) && node.name.getText(file) === 'upsertFindings') methods.push(node);
    if (ts.isStringLiteral(node) && node.text === marker) markers.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (methods.length !== 1 || markers.length !== 1) fail();
  const method = methods[0];
  const identifier = (node: ts.Node | undefined): string => {
    if (!node || !ts.isIdentifier(node) || !/^[A-Za-z_$][\w$]*$/.test(node.getText(file))) return fail();
    return node.getText(file);
  };
  const parameter = (index: number) => {
    const param = method.parameters[index];
    if (!param || param.dotDotDotToken || param.initializer) return fail();
    return identifier(param.name);
  };
  const request = parameter(0);
  const origin = parameter(1);
  if (request === origin) fail();
  const literal = markers[0];
  const construction = literal.parent;
  if (!ts.isNewExpression(construction) || construction.arguments?.length !== 1 || construction.arguments[0] !== literal) return fail();
  const constructor = identifier(construction.expression);
  const statement = construction.parent;
  if (!ts.isThrowStatement(statement)) return fail();
  const branch = statement.parent;
  if (!ts.isIfStatement(branch) || branch.thenStatement !== statement || branch.elseStatement) return fail();
  const condition = branch.expression;
  if (!ts.isBinaryExpression(condition) || condition.operatorToken.kind !== ts.SyntaxKind.GreaterThanToken
    || !ts.isPropertyAccessExpression(condition.left) || condition.left.name.text !== 'length') return fail();
  const candidates = identifier(condition.left.expression);
  identifier(condition.right);
  let owner: ts.Node | undefined = branch.parent;
  while (owner && owner !== method) owner = owner.parent;
  if (!owner) fail();
  const offset = statement.getStart(file);
  const { line: lineNumber, character: columnNumber } = file.getLineAndCharacterOfPosition(offset);
  return { request, origin, candidates, constructor, offset, lineNumber, columnNumber };
}

// The whole enclosing method is matched so a reassignment, shadow, altered
// ordinal allocator, or different retained-ID producer cannot silently pass.
const retainedMethod = 'upsertFindings($request,$origin,$authorize){return $enqueue(async()=>{if(!$valid($request))throw new $fault("Invalid findings batch");if(!$canonical($origin))throw new $fault("Invalid canonical origin");const $materialized=[],$ordinals=new Map;for(const $row of $request.findings){const $fingerprint=await $fingerprintOf($row);if($request.version===1){const $legacy=$row;if($legacy.opaqueFingerprint!==$fingerprint)throw new $fault("Invalid semantic fingerprint");$materialized.push($legacy)}else{const $legacy=($ordinals.get($fingerprint)??0)+1;$ordinals.set($fingerprint,$legacy),$materialized.push({...$row,version:1,opaqueFingerprint:$fingerprint,ordinal:$legacy})}}const $identity=$materialized.map($row=>`${$row.opaqueFingerprint}:${$row.ordinal}`);if(new Set($identity).size!==$identity.length)throw new $fault("Duplicate finding identity");const $digest=await $hash([$origin,$materialized.map($row=>[$row.version,$row.requestId,$row.kind,$row.reason,$row.screenedExcerpt,$row.opaqueFingerprint,$row.ordinal])]),$ids=await Promise.all($materialized.map(async $row=>`f_${await $hash([$origin,$row.opaqueFingerprint,$row.ordinal])}`)),{state:$state,receipts:$receipts}=await $load(),$prior=$receipts.find($row=>$row.requestId===$request.requestId);if($prior){if($prior.digest!==$digest)throw new $fault("Request ID collision");if($prior.outcome.ids.length!==$ids.length||$prior.outcome.ids.some(($row,$fingerprint)=>$row!==$ids[$fingerprint]))throw new $fault("Corrupt receipt outcome");if($authorize&&!await $authorize())throw new $authFault;return{ids:[...$prior.outcome.ids]}}const $clock=($options.now??(()=>new Date))();if(!($clock instanceof Date)||!Number.isFinite($clock.getTime()))throw new Error("Invalid clock");const $timestamp=$clock.toISOString(),$history=$retain($state.reviewHistory,$state.retentionPolicy,$clock.getTime()).map($row=>({...$row}));for(const[$row,$fingerprint]of $materialized.entries()){const $legacy=$ids[$row],$current=$history.find($entry=>$entry.id===$legacy);if($current){if($current.origin!==$origin||$current.opaqueFingerprint!==$fingerprint.opaqueFingerprint||$current.ordinal!==$fingerprint.ordinal)throw new $fault("Finding ID collision");if($timestamp<$current.latestSeen)throw new Error("Clock precedes latest observation");$current.kind=$fingerprint.kind,$current.reason=$fingerprint.reason,$current.screenedExcerpt=$fingerprint.screenedExcerpt,$current.latestSeen=$timestamp}else $history.push({id:$legacy,origin:$origin,kind:$fingerprint.kind,reason:$fingerprint.reason,screenedExcerpt:$fingerprint.screenedExcerpt,opaqueFingerprint:$fingerprint.opaqueFingerprint,ordinal:$fingerprint.ordinal,firstSeen:$timestamp,latestSeen:$timestamp,status:"needs-review"})}if($history.length>$limit)throw new $fault("Review history capacity exceeded");if(!$validateHistory($history))throw new $fault("Invalid review history");const $receipt={requestId:$request.requestId,digest:$digest,outcome:{ids:$ids}},$nextReceipts=[...$receipts,$receipt].slice(-$limit);if($authorize&&!await $authorize())throw new $authFault;return await chrome.storage.local.set({reviewHistory:$history,receipts:$nextReceipts}),{ids:[...$ids]}})}';
const hashFunction = 'async function $hash($input){const $bytes=new TextEncoder().encode(JSON.stringify($input)),$digest=await crypto.subtle.digest("SHA-256",$bytes);return Array.from(new Uint8Array($digest),$byte=>$byte.toString(16).padStart(2,"0")).join("")}';
const fingerprintFunction = 'async function $fingerprintOf($input){const $plain=`${$input.kind}\\0${$input.reason}\\0${$input.screenedExcerpt}`,$digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode($plain));return Array.from(new Uint8Array($digest),$byte=>$byte.toString(16).padStart(2,"0")).join("")}';

export function resolveV3CapacityWitness(source: string) {
  const base = resolveCapacityDebugger(source);
  const fail = (): never => { throw Error('Capacity diagnostic worker structure missing or ambiguous'); };
  const parse = (text: string) => ts.createSourceFile('worker.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const actual = parse(source);
  const methods: ts.MethodDeclaration[] = [];
  const functions: ts.FunctionDeclaration[] = [];
  function visit(node: ts.Node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(actual) === 'upsertFindings') methods.push(node);
    if (ts.isFunctionDeclaration(node)) functions.push(node);
    ts.forEachChild(node, visit);
  }
  visit(actual);
  function match(template: ts.SourceFile, pattern: ts.Node, node: ts.Node, names: Map<string, string>): boolean {
    if (pattern.kind !== node.kind) return false;
    if (ts.isIdentifier(pattern) && ts.isIdentifier(node) && pattern.text.startsWith('$')) {
      if (names.has(pattern.text)) return names.get(pattern.text) === node.text;
      if (Array.from(names.values()).includes(node.text)) return false;
      names.set(pattern.text, node.text);
      return true;
    }
    const left = pattern.getChildren(template), right = node.getChildren(actual);
    return left.length === right.length && (left.length
      ? left.every((child, i) => match(template, child, right[i], names))
      : pattern.getText(template) === node.getText(actual));
  }
  const pattern = parse(`class Store{${retainedMethod}}`);
  const type = pattern.statements[0];
  const names = new Map<string, string>();
  if (methods.length !== 1 || !ts.isClassDeclaration(type) || !match(pattern, type.members[0], methods[0], names)) return fail();
  for (const [key, grammar] of [['$hash', hashFunction], ['$fingerprintOf', fingerprintFunction]]) {
    const name = names.get(key) ?? fail();
    const hits = functions.filter(node => node.name?.text === name);
    const template = parse(grammar);
    if (hits.length !== 1 || !match(template, template.statements[0], hits[0], new Map())) return fail();
  }
  const ids = names.get('$ids') ?? fail();
  const history = base.candidates;
  return { ...base, expression(expectedIds: readonly string[], expectedOrigin: string) {
    if (!Array.isArray(expectedIds) || expectedIds.length < 1 || expectedIds.length > 2
      || Array.from(expectedIds).some(id => typeof id !== 'string' || !/^f_[a-f0-9]{64}$/.test(id))
      || new Set(expectedIds).size !== expectedIds.length) return fail();
    let origin: URL;
    try { origin = new URL(expectedOrigin); } catch { return fail(); }
    if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== expectedOrigin) return fail();
    const expected = Array.from(expectedIds, (id, index) => `${ids}[${index}]===${JSON.stringify(id)}`).join('&&');
    const request = base.request, count = expectedIds.length;
    // Reads only checked scalars. IDs are authored fixture expectations, never
    // exported from the worker. Correlate this worker branch with content by requestId.
    return `({requestId:${request}.requestId,candidateCount:${history}.length,retainedCount:${ids}.length,matches:${request}.version===2&&${base.origin}===${JSON.stringify(expectedOrigin)}&&${request}.findings.length===${count}&&${ids}.length===${count}&&${history}.length>500&&${expected}})`;
  } };
}
