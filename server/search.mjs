import { visible } from '../messages.mjs';
import { readable } from '../viewer/transcript.js';

// One document per title or visible message, so a hit identifies a specific
// version of a turn. The external-content table also indexes graph replacements.
const schema = `
  CREATE TABLE search_docs (
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL, chat TEXT NOT NULL, node TEXT,
    title TEXT, body TEXT, FOREIGN KEY(scope,chat) REFERENCES chats(scope,id) ON DELETE CASCADE
  );
  CREATE INDEX search_chat ON search_docs(scope,chat);
  CREATE VIRTUAL TABLE chat_fts USING fts5(title,body,content='search_docs',content_rowid='id',
    tokenize='unicode61 remove_diacritics 2');
  CREATE TRIGGER search_add AFTER INSERT ON search_docs BEGIN
    INSERT INTO chat_fts(rowid,title,body) VALUES(new.id,new.title,new.body);
  END;
  CREATE TRIGGER search_remove AFTER DELETE ON search_docs BEGIN
    INSERT INTO chat_fts(chat_fts,rowid,title,body) VALUES('delete',old.id,old.title,old.body);
  END;
  CREATE TRIGGER search_title AFTER INSERT ON chats BEGIN
    INSERT INTO search_docs(scope,chat,title) VALUES(new.scope,new.id,new.title);
  END;
  CREATE TRIGGER search_rename AFTER UPDATE OF title ON chats WHEN old.title<>new.title BEGIN
    DELETE FROM search_docs WHERE scope=old.scope AND chat=old.id AND node IS NULL;
    INSERT INTO search_docs(scope,chat,title) VALUES(new.scope,new.id,new.title);
  END;
  INSERT INTO search_docs(scope,chat,title) SELECT scope,id,title FROM chats;
`;

// Treat punctuation and FTS operators as user text, not a MATCH expression.
// Quoted phrases are exact; the final unquoted word can still be in progress.
function expression(input) {
  const terms=[];
  for (const [raw,phrase] of input.matchAll(/"([^"]+)"|[\p{L}\p{M}\p{N}]+/gu)) {
    const words=phrase?.match(/[\p{L}\p{M}\p{N}]+/gu);
    if (phrase && !words) continue;
    terms.push('"'+(words?words.join(' '):raw)+'"');
  }
  if (!terms.length) return '';
  return terms.join(' AND ')+(input.endsWith('"')?'':'*');
}

const orders={
  relevance:'score, activity DESC', new:'activity DESC, score', old:'activity ASC NULLS LAST, score',
  title:'p.title COLLATE NOCASE, score'
};
const pageSize=50;

export function createSearch(db,transaction) {
  const install=!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_fts'").get();
  // Version 1 indexes the same readable Markdown as the viewer, not DIL source.
  const rebuild=install || db.prepare('PRAGMA user_version').get().user_version<1;
  const initialize=()=>{
    if (install) db.exec(schema);
    const remove=db.prepare('DELETE FROM search_docs WHERE scope=? AND chat=? AND node IS NOT NULL');
    const insert=db.prepare('INSERT INTO search_docs(scope,chat,node,body) VALUES(?,?,?,?)');
    function index(scope,chat,mapping) {
      for (const node in mapping) {
        const {message}=mapping[node];
        if (!visible(message)) continue;
        const text=readable({message,visible:true});
        if (text.trim()) insert.run(scope,chat,node,text);
      }
    }
    if (rebuild) {
      if (!install) db.exec('DELETE FROM search_docs WHERE node IS NOT NULL');
      for (const row of db.prepare('SELECT scope,id,graph FROM chats WHERE graph IS NOT NULL').iterate()) {
        index(row.scope,row.id,JSON.parse(row.graph).mapping);
      }
      db.exec('PRAGMA user_version=1');
    }
    return (scope,chat,mapping)=>{
      remove.run(scope,chat);
      index(scope,chat,mapping);
    };
  };
  const replace=rebuild?transaction(initialize):initialize();

  function search({query,scope=null,archived=false,order='relevance',offset=0}) {
    const match=expression(query.trim().normalize('NFC'));
    if (!match) return {items:[],total:0};
    const sort=Object.hasOwn(orders,order)?orders[order]:orders.relevance;
    // Score each document once. Fetch snippets only for the best hit of each
    // chat on the requested page, not for every matching message in the archive.
    const items=db.prepare(`WITH hits AS MATERIALIZED (
        SELECT d.id,d.scope,d.chat,bm25(chat_fts,8.0,1.0) AS score
        FROM chat_fts JOIN search_docs d ON d.id=chat_fts.rowid
        WHERE chat_fts MATCH ? AND (? IS NULL OR d.scope=?)
      ), best AS (
        SELECT *,row_number() OVER (PARTITION BY scope,chat ORDER BY score,id) AS position FROM hits
      ), matches AS (
        SELECT c.scope,c.id,c.title,c.archived,c.listed,c.graph IS NOT NULL AS ready,c.error,
          c.catalog_key IS NOT c.verified_key AS changed,c.last_message,c.updated,c.created,
          coalesce(c.last_message,c.updated,c.created) AS activity,b.id AS doc,b.score
        FROM best b JOIN chats c ON c.scope=b.scope AND c.id=b.chat
        WHERE b.position=1 AND (? OR NOT c.archived)
      ), page AS MATERIALIZED (
        SELECT *,count(*) OVER () AS total FROM matches p
        ORDER BY ${sort},p.scope,p.id LIMIT ? OFFSET ?
      )
      SELECT p.scope,p.id,p.title,p.archived,p.listed,p.ready,p.error,p.changed,p.last_message,p.updated,p.created,
        p.total,d.node,s.email,s.label,s.workspace,
        snippet(chat_fts,-1,char(1),char(2),'…',28) AS excerpt
      FROM page p JOIN search_docs d ON d.id=p.doc JOIN scopes s ON s.id=p.scope
        CROSS JOIN chat_fts ON chat_fts.rowid=p.doc
      WHERE chat_fts MATCH ? ORDER BY ${sort},p.scope,p.id`).all(match,scope,scope,Number(archived),pageSize,offset,match);
    return {items,total:items[0]?.total??0};
  }
  return {replace,search};
}
