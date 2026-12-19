import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { seconds, visible } from '../messages.mjs';
import { createSearch } from './search.mjs';
import { downloadImage, imageSource } from './images.mjs';

export const DAY = 86_400_000;
const ROTATION_BATCH = 8;
const digest = value => createHash('sha256').update(value).digest('hex');
// Ignore key ordering, not graph structure or message content.
const canonical = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
};
const string = value => typeof value === 'string' ? value : '';
export function uid(value) {
  if (typeof value !== 'string' || !/^[\w:-]{1,160}$/.test(value)) throw problem(400, 'Invalid identifier');
  return value;
}
export function problem(status, message) { return Object.assign(new Error(message), { status }); }

export function assetRefs(mapping) {
  const refs = new Map();
  const add = (nodeId, pointer, name, id = typeof pointer==='string' &&
    pointer.match(/(?:^|[\/:#])(file[_-][A-Za-z0-9_-]+)(?=$|#)/)?.[1]) => {
    if (!id) return;
    if (!refs.has(id)) refs.set(id, { pointers: new Set(), refs: new Set(), names: new Set() });
    const record = refs.get(id);
    record.pointers.add(pointer); record.refs.add(nodeId);
    if (typeof name === 'string' && name) record.names.add(name.split(/[\\/]/).at(-1));
  };
  for (const [nodeId, node] of Object.entries(mapping)) {
    const message = node.message;
    for (const part of Array.isArray(message?.content?.parts) ? message.content.parts : []) add(nodeId, part?.asset_pointer);
    for (const a of Array.isArray(message?.metadata?.attachments) ? message.metadata.attachments : []) add(nodeId, a?.id, a?.name);
    if (message?.author?.role !== 'assistant') continue;
    const results=message.metadata?.model_dil_v2?.appData?.opGenui?.componentResults;
    if (!results) continue;
    for (const result of Object.values(results)) {
      if (result?.status!=='resolved' || !['AsyncImage','AsyncImageGroup'].includes(result.componentName)) continue;
      const images=result.state?.images;
      if (!Array.isArray(images)) continue;
      for (const image of images) {
        const url=imageSource(image);
        if (url) add(nodeId,url,image.alt || image.title || image.image_search_query || 'Artifact image','image-'+digest(url));
      }
    }
  }
  return refs;
}

function normalizeGraph(record) {
  const id = uid(record.id);
  const { mapping, current_node: current } = record;
  if (!mapping || Array.isArray(mapping) || typeof mapping !== 'object' || !Object.hasOwn(mapping, current)) {
    throw problem(422, 'Provider did not return a complete message graph');
  }
  const roots = Object.keys(mapping).filter(k => mapping[k]?.parent == null);
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const key = stack.pop();
    const node = mapping[key];
    if (!node || seen.has(key) || !Array.isArray(node.children)) throw problem(422, 'Invalid message graph');
    seen.add(key);
    for (const child of node.children) {
      if (!Object.hasOwn(mapping, child) || mapping[child].parent !== key) throw problem(422, 'Broken message link');
      stack.push(child);
    }
  }
  if (roots.length !== 1 || seen.size !== Object.keys(mapping).length) throw problem(422, 'Disconnected message graph');
  return { id, title: string(record.title) || 'Untitled chat', createTime: seconds(record.create_time),
    updateTime: seconds(record.update_time), rootNodeId: roots[0], currentNodeId: current, mapping,
    coverage: record.coverage === 'conversation' ? 'conversation' : 'expanded-catalog' };
}

// Include edits and retries even if the user switched back to an earlier path.
function lastMessage(mapping) {
  let latest = null;
  for (const id in mapping) {
    const {message} = mapping[id];
    if (!visible(message)) continue;
    const stamp = seconds(message.create_time) ?? seconds(message.update_time);
    if (stamp != null && (latest == null || stamp > latest)) latest = stamp;
  }
  return latest;
}

export function ancestorPath(mapping, id) {
  const path = [];
  for (let k = id; k != null; k = mapping[k].parent) path.push(k);
  return path.reverse();
}

function branchFrom(graph) {
  // A copied path can contain older provenance. The closest marker to the tip
  // represents the chat it was branched from, rather than a further ancestor.
  for (let k = graph.currentNodeId; k != null; k = graph.mapping[k].parent) {
    const id = graph.mapping[k].message?.metadata?.branching_from_conversation_id;
    if (typeof id === 'string' && /^[\w:-]{1,160}$/.test(id) && id !== graph.id) return { id, k };
  }
}

export function createStore(filename, clock = Date.now) {
  const db = new DatabaseSync(filename);
  db.exec(    `PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS scopes (id TEXT PRIMARY KEY, account TEXT NOT NULL, workspace TEXT NOT NULL,
      email TEXT NOT NULL, label TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, catalog_at INTEGER);
    CREATE TABLE IF NOT EXISTS chats (scope TEXT NOT NULL REFERENCES scopes(id), id TEXT NOT NULL, title TEXT NOT NULL,
      created REAL, updated REAL, archived INTEGER NOT NULL DEFAULT 0, listed INTEGER NOT NULL DEFAULT 1,
      catalog_key TEXT NOT NULL, verified_key TEXT, verified_at INTEGER, hash TEXT, graph TEXT, error TEXT,
      PRIMARY KEY(scope,id));
    CREATE TABLE IF NOT EXISTS branches (scope TEXT NOT NULL, parent TEXT NOT NULL, child TEXT NOT NULL, fork TEXT NOT NULL,
      PRIMARY KEY(scope,child), FOREIGN KEY(scope,child) REFERENCES chats(scope,id));
    CREATE INDEX IF NOT EXISTS branch_lookup ON branches(scope,parent);
    CREATE TABLE IF NOT EXISTS blobs (scope TEXT NOT NULL REFERENCES scopes(id), sha TEXT NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY(scope,sha));
    CREATE TABLE IF NOT EXISTS assets (scope TEXT NOT NULL REFERENCES scopes(id), id TEXT NOT NULL, status INTEGER NOT NULL,
      mime TEXT, sha TEXT, checked_at INTEGER NOT NULL, PRIMARY KEY (scope,id), FOREIGN KEY(scope,sha) REFERENCES blobs(scope,sha));`);
  db.exec(`CREATE TABLE IF NOT EXISTS chat_assets (scope TEXT NOT NULL, chat TEXT NOT NULL, asset TEXT NOT NULL,
    PRIMARY KEY(scope,chat,asset), FOREIGN KEY(scope,chat) REFERENCES chats(scope,id));`);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  const stmt = sql => db.prepare(sql);
  if (!stmt("SELECT 1 FROM pragma_table_info('assets') WHERE name='stage'").get()) {
    db.exec('ALTER TABLE assets ADD COLUMN stage TEXT');
  }
  if (!stmt("SELECT 1 FROM pragma_table_info('chats') WHERE name='last_message'").get()) {
    transaction(()=>{
      db.exec('ALTER TABLE chats ADD COLUMN last_message REAL');
      // Read one graph at a time. Older archives discarded ISO catalog dates.
      const read = stmt('SELECT graph FROM chats WHERE rowid=?');
      const update = stmt('UPDATE chats SET last_message=? WHERE rowid=?');
      for (const {rowid} of stmt('SELECT rowid FROM chats WHERE graph IS NOT NULL').all()) {
        update.run(lastMessage(JSON.parse(read.get(rowid).graph).mapping),rowid);
      }
    });
  }
  const index = createSearch(db,transaction);
  // Old graphs already contain the component results. Index them without
  // changing graph verification dates or making any network requests.
  if (stmt('PRAGMA user_version').get().user_version<2) transaction(()=>{
    const insert=stmt('INSERT OR IGNORE INTO chat_assets VALUES(?,?,?)');
    for (const row of stmt("SELECT scope,id,graph FROM chats WHERE instr(graph,'AsyncImage')").iterate()) {
      for (const id of assetRefs(JSON.parse(row.graph).mapping).keys()) insert.run(row.scope,row.id,id);
    }
    db.exec('PRAGMA user_version=2');
  });
  const getScope = stmt('SELECT * FROM scopes WHERE id=?');
  const chat = stmt('SELECT * FROM chats WHERE scope=? AND id=?');
  function checkRevision(scope, revision) {
    uid(scope);
    if (getScope.get(scope)?.revision !== revision) throw problem(409, 'A newer sync started; run sync again');
  }
  function pendingAssets(scope, pattern, now) {
    return stmt(`SELECT DISTINCT f.asset FROM chat_assets f
      LEFT JOIN assets a ON f.scope=a.scope AND f.asset=a.id
      WHERE f.scope=? AND f.asset GLOB ? AND (a.id IS NULL OR (a.status<>200 AND a.checked_at<=?))`)
      .all(scope,pattern,now-DAY).map(r=>r.asset);
  }
  // Query after graph updates so replaced image URLs never enter the download queue.
  function pendingImages({scope,revision}) {
    checkRevision(scope,revision);
    return pendingAssets(scope,'image-*',clock());
  }
  function catalog({ identity, items, reconcile = false, focus }) {
    const account = uid(identity?.account), workspace = uid(identity?.workspace);
    if (!Array.isArray(items)) throw problem(400, 'Missing catalog items');
    if (focus != null) uid(focus);
    const rows = new Map();
    for (const item of items) {
      const id = uid(item.id);
      const updated = seconds(item.update_time);
      rows.set(id, { id, title: string(item.title) || 'Untitled chat', created: seconds(item.create_time),
        updated, archived: Boolean(item.is_archived), key: JSON.stringify([
          item.title, updated, seconds(item.latest_assistant_turn_created_at), item.current_node ?? null,
          Boolean(item.is_archived)]) });
    }
    const scope = digest(JSON.stringify([account, workspace]));
    const now = clock();
    return transaction(() => {
      stmt(`INSERT INTO scopes(id,account,workspace,email,label,revision,catalog_at) VALUES(?,?,?,?,?,1,?)
        ON CONFLICT(id) DO UPDATE SET email=excluded.email,label=excluded.label,revision=revision+1,catalog_at=excluded.catalog_at`)
        .run(scope, account, workspace, string(identity.email), string(identity.label), now);
      const previous = stmt('SELECT id FROM chats WHERE scope=? AND listed=1').all(scope);
      const unlist = stmt('UPDATE chats SET listed=0 WHERE scope=? AND id=?');
      for (const { id } of previous) if (!rows.has(id)) unlist.run(scope,id);
      const upsert = stmt(`INSERT INTO chats(scope,id,title,created,updated,archived,catalog_key) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(scope,id) DO UPDATE SET title=excluded.title,created=excluded.created,updated=excluded.updated,
          archived=excluded.archived,catalog_key=excluded.catalog_key,listed=1`);
      for (const row of rows.values()) upsert.run(scope,row.id,row.title,row.created,row.updated,Number(row.archived),row.key);
      const catalogRows = stmt('SELECT id, catalog_key, verified_key, verified_at, error FROM chats WHERE scope=? AND listed=1').all(scope);
      const wanted = new Set(catalogRows.filter(r => reconcile || r.verified_at == null || r.error || r.catalog_key !== r.verified_key).map(r=>r.id));
      if (focus) wanted.add(focus);
      if (!reconcile) {
        const oldest = catalogRows.filter(r => !wanted.has(r.id) && now - r.verified_at >= DAY)
          .sort((a,b)=>a.verified_at-b.verified_at).slice(0, ROTATION_BATCH);
        for (const r of oldest) wanted.add(r.id);
      }
      return { scope, revision: getScope.get(scope).revision, wanted: [...wanted], listed: rows.size,
        attachmentIds:pendingAssets(scope,'file*',now) };
    });
  }
  function saveGraph({ scope, revision, graph: record }) {
    checkRevision(scope, revision);
    const graph = normalizeGraph(record);
    const key = digest(canonical([graph.currentNodeId, graph.mapping, graph.coverage]));
    const prev = chat.get(scope,graph.id), now = clock();
    if (graph.coverage==='conversation' && prev?.graph && JSON.parse(prev.graph).coverage==='expanded-catalog') {
      throw problem(422,'Chat moved in the catalog; kept the more complete graph. Retry sync.');
    }
    if (prev?.listed && prev.updated != null && graph.updateTime != null && graph.updateTime < prev.updated) {
      throw problem(422,'ChatGPT returned a graph older than its catalog entry. Retry sync.');
    }
    const assets = assetRefs(graph.mapping);
    return transaction(() => {
      if (!prev) stmt(`INSERT INTO chats(scope,id,title,created,updated,listed,catalog_key) VALUES(?,?,?,?,?,0,'')`)
        .run(scope,graph.id,graph.title,graph.createTime,graph.updateTime);
      const changed = prev?.hash !== key;
      if (changed) {
        stmt('UPDATE chats SET hash=?,graph=?,last_message=? WHERE scope=? AND id=?')
          .run(key,JSON.stringify(graph),lastMessage(graph.mapping),scope,graph.id);
        index.replace(scope,graph.id,graph.mapping);
        stmt('DELETE FROM branches WHERE scope=? AND child=?').run(scope,graph.id);
        const parent = branchFrom(graph);
        if (parent) stmt('INSERT INTO branches VALUES(?,?,?,?)').run(scope,parent.id,graph.id,parent.k);
        stmt('DELETE FROM chat_assets WHERE scope=? AND chat=?').run(scope,graph.id);
        const reference=stmt('INSERT INTO chat_assets VALUES(?,?,?)');
        for (const id of assets.keys()) reference.run(scope,graph.id,id);
      }
      stmt('UPDATE chats SET verified_at=?,verified_key=catalog_key,error=NULL WHERE scope=? AND id=?').run(now,scope,graph.id);
      const existing = stmt('SELECT status,checked_at FROM assets WHERE scope=? AND id=?');
      const missingAssets = [];
      for (const id of assets.keys()) {
        if (id.startsWith('image-')) continue;
        const row = existing.get(scope,id);
        if (!row || row.status!==200 && now-row.checked_at>=DAY) missingAssets.push(id);
      }
      return { changed, missingAssets };
    });
  }
  function recordFailures({ scope, revision, failures }) {
    checkRevision(scope,revision);
    if (!Array.isArray(failures)) throw problem(400,'Missing sync failures');
    const update = stmt('UPDATE chats SET error=? WHERE scope=? AND id=?');
    transaction(() => {for (const f of failures) update.run(string(f.error).slice(0,240)||'Fetch failed',scope,uid(f.id));});
  }
  function saveAsset({ scope, revision, id, status, mime, base64, stage }) {
    checkRevision(scope,revision); uid(id);
    if (id.startsWith('image-')) throw problem(400,'Use the artifact image endpoint');
    if (!Number.isInteger(status) || status < 200 || status > 599) throw problem(400,'Invalid file status');
    const good = status === 200;
    if (good && (typeof base64 !== 'string' || base64.length === 0 || base64.length > 23_000_000)) throw problem(400,'Invalid attachment payload');
    const bytes = good ? Buffer.from(base64,'base64') : null;
    if (good && bytes.length === 0) throw problem(400,'Empty attachment');
    persistAsset(scope,id,{status,mime,stage,bytes});
  }
  function persistAsset(scope,id,{status,mime,stage,bytes=null}) {
    const good=status===200;
    const failureStage = !good && ['lookup','download','validation','size-limit'].includes(stage) ? stage : null;
    const sha = bytes && digest(bytes);
    transaction(() => {
      if (good) stmt('INSERT OR IGNORE INTO blobs VALUES(?,?,?)').run(scope,sha,bytes);
      stmt(`INSERT INTO assets(scope,id,status,mime,sha,checked_at,stage) VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope,id) DO UPDATE SET
        status=excluded.status,mime=excluded.mime,sha=excluded.sha,checked_at=excluded.checked_at,stage=excluded.stage
        WHERE assets.status<>200 OR excluded.status=200`).run(scope,id,status,good?string(mime):'',sha,clock(),failureStage);
    });
  }
  const getAsset = stmt(`SELECT a.id,a.status,a.mime,a.sha,a.checked_at,a.stage,length(b.bytes) AS size FROM assets a
    LEFT JOIN blobs b ON b.scope=a.scope AND b.sha=a.sha WHERE a.scope=? AND a.id=?`);
  async function cacheImage({scope,revision,id}, request) {
    checkRevision(scope,revision);
    if (!uid(id).startsWith('image-')) throw problem(400,'Invalid image ID');
    const existing=getAsset.get(scope,id);
    if (existing && (existing.status===200 || clock()-existing.checked_at<DAY)) return {status:existing.status};
    // Resolve only from this workspace's current graph, never a caller-provided URL.
    const row=stmt(`SELECT c.graph FROM chat_assets f JOIN chats c ON c.scope=f.scope AND c.id=f.chat
      WHERE f.scope=? AND f.asset=? LIMIT 1`).get(scope,id);
    const url=row && assetRefs(JSON.parse(row.graph).mapping).get(id)?.pointers.values().next().value;
    if (!url) throw problem(404,'No such artifact image');
    const result=await downloadImage(url,request);
    checkRevision(scope,revision);
    persistAsset(scope,id,result);
    return {status:result.status};
  }
  function tree(scope, root) {
    uid(scope); uid(root);
    const source = chat.get(scope,root);
    if (!source?.graph) throw problem(404,'Chat has no local graph yet');
    const conversations = {}, detachedBranches = [], attachments = {}, visited = new Set();
    const lookup = stmt('SELECT child,fork FROM branches WHERE scope=? AND parent=? ORDER BY child');
    function visit(row) {
      if (visited.has(row.id)) return;
      visited.add(row.id);
      const graph = JSON.parse(row.graph);
      const { mapping } = graph;
      conversations[row.id] = { ...graph, title:row.title, listed:Boolean(row.listed), verifiedAt: row.verified_at, syncError:row.error,
        stale: row.catalog_key !== row.verified_key || Boolean(row.error), url: 'https://chatgpt.com/c/' + row.id,
        activeHistoryMessageIds: ancestorPath(mapping,graph.currentNodeId).filter(id=>mapping[id].message) };
      for (const [id, info] of assetRefs(mapping)) {
        if (!Object.hasOwn(attachments,id)) {
          const file = getAsset.get(scope,id);
          attachments[id] = { availability:file?.status===200?'included':file?'unavailable':'not-fetched', httpStatus:file?.status??null,
            checkedAt:file?.checked_at, failureStage:file?.stage??undefined,
            originalNames:[], pointers:[], references:[], archivePath:file?.status===200?'attachments/'+id:undefined,
            sha256:file?.sha??undefined, mimeType:file?.mime??undefined, byteLength:file?.size??undefined };
        }
        const a=attachments[id];
        for (const name of info.names) if (!a.originalNames.includes(name)) a.originalNames.push(name);
        for (const pointer of info.pointers) if (!a.pointers.includes(pointer)) a.pointers.push(pointer);
        for (const messageId of info.refs) a.references.push({ conversation:row.id,messageId });
      }
      for (const edge of lookup.all(scope,row.id)) {
        if (visited.has(edge.child)) continue;
        const child = chat.get(scope,edge.child);
        if (!child?.graph) continue;
        detachedBranches.push({ parentConversationId:row.id,childConversationId:edge.child,forkMessageId:edge.fork,
          verified: Object.hasOwn(mapping,edge.fork) });
        visit(child);
      }
    }
    visit(source);
    const scopeRow = getScope.get(scope);
    return { format:'chatgpt-conversation-tree',schemaVersion:1,exportedAt:new Date(clock()).toISOString(),
      rootConversationId:root,coverage:{ catalogAt:scopeRow.catalog_at, detached:'indexed chats only' },
      conversations,detachedBranches,attachments };
  }
  return { catalog,saveGraph,recordFailures,saveAsset,pendingImages,cacheImage,tree,search:index.search,
    scopes:()=>stmt(`WITH files AS (
        SELECT f.scope,count(*) AS files,count(a.status) AS checked,count(*) FILTER (WHERE a.status=200) AS saved
        FROM (SELECT DISTINCT scope,asset FROM chat_assets) f
        LEFT JOIN assets a ON f.scope=a.scope AND f.asset=a.id GROUP BY f.scope
      )
      SELECT s.id,s.email,s.label,s.workspace,s.catalog_at,coalesce(f.files,0) AS files,
        coalesce(f.checked,0) AS checked,coalesce(f.saved,0) AS saved
      FROM scopes s LEFT JOIN files f ON f.scope=s.id ORDER BY s.email,s.label,s.workspace`).all(),
    chats:scope=>stmt(`SELECT c.id,c.title,c.created,c.updated,c.last_message,c.archived,c.listed,c.verified_at,c.error,c.graph IS NOT NULL AS ready,
      c.catalog_key IS NOT c.verified_key AS changed,b.parent,count(f.asset) AS files,
      count(*) FILTER (WHERE a.status=200) AS saved,
      json_group_array(json_object('id',a.id,'status',a.status,'stage',a.stage,'checkedAt',a.checked_at))
        FILTER (WHERE a.status<>200) AS fileIssues
      FROM chats c LEFT JOIN branches b ON c.scope=b.scope AND c.id=b.child
      LEFT JOIN chat_assets f ON c.scope=f.scope AND c.id=f.chat
      LEFT JOIN assets a ON f.scope=a.scope AND f.asset=a.id
      WHERE c.scope=? GROUP BY c.id ORDER BY coalesce(c.last_message,c.updated,c.created) DESC,c.id`).all(uid(scope)).map(row=>{
        row.fileIssues=JSON.parse(row.fileIssues);
        return row;
      }),
    asset:(scope,id)=>stmt(`SELECT mime,bytes FROM assets a JOIN blobs b ON a.scope=b.scope AND a.sha=b.sha
      WHERE a.scope=? AND a.id=? AND a.status=200`).get(uid(scope),uid(id)), close:()=>db.close() };
}
