import { randomBytes } from 'crypto';
function makeError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function uid() { return randomBytes(16).toString('hex'); }
function now() { return Date.now(); }
function cleanStr(v, max = 20000) { return String(v ?? '').trim().slice(0, max); }
function arr(v) { return Array.isArray(v) ? v : (typeof v === 'string' ? v.split(',').map(s=>s.trim()).filter(Boolean) : []); }

function normalizeMemoryRow(row) {
  if (!row) return row;
  return {
    id: row.id,
    kind: 'memory',
    item_type: row.item_type || 'memory',
    title: row.title,
    content: row.content || '',
    tags: row.tags || [],
    notes: row.notes || '',
    source_url: row.source_url || '',
    folder_id: row.folder_id,
    project: row.metadata?.project || null,
    scope: row.metadata?.scope || 'global',
    metadata: row.metadata || {},
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function scoreMatch(query, item) {
  const q = cleanStr(query).toLowerCase();
  if (!q) return 0;
  const hay = [item.title, item.content, (item.tags||[]).join(' '), item.notes, item.source_url, JSON.stringify(item.metadata||{})].join(' ').toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  let score = 0;
  for (const t of terms) {
    if (item.title?.toLowerCase().includes(t)) score += 5;
    if ((item.tags||[]).some(tag => String(tag).toLowerCase() === t)) score += 4;
    if (hay.includes(t)) score += 1;
  }
  // phrase bonus
  if (hay.includes(q)) score += 3;
  return score;
}

async function safeInsertVersion(sb, userId, item, changeType) {
  try {
    const { data: existing } = await sb.from('knowledge_versions')
      .select('version_no')
      .eq('user_id', userId).eq('item_id', item.id)
      .order('version_no', { ascending: false }).limit(1).maybeSingle();
    const versionNo = (existing?.version_no || 0) + 1;
    const row = {
      id: uid(),
      user_id: userId,
      item_id: item.id,
      item_kind: 'library_item',
      version_no: versionNo,
      title: item.title || '',
      content: item.content || '',
      tags: item.tags || [],
      notes: item.notes || '',
      metadata: item.metadata || {},
      source_url: item.source_url || item.sourceUrl || '',
      change_type: changeType,
      created_at: now(),
    };
    const { error } = await sb.from('knowledge_versions').insert(row);
    if (error) return { saved: false, reason: error.message };
    return { saved: true, version_no: versionNo };
  } catch (e) {
    return { saved: false, reason: e.message };
  }
}

export async function runKnowledgeTool(name, a, ctx) {
  const { sb, user } = ctx;
  const userId = user.id;
  const t = now();

  // Aliases for market intelligence capabilities
  if (name === 'competitor_analysis') return runKnowledgeTool('start_market_research', { ...a, scope: a.scope || 'competitor' }, ctx);
  if (name === 'product_research') return runKnowledgeTool('start_market_research', { ...a, scope: a.scope || 'product' }, ctx);
  if (name === 'market_intelligence') return runKnowledgeTool('start_market_research', { ...a, scope: a.scope || 'market' }, ctx);

  switch (name) {
    case 'save_memory': {
      const title = cleanStr(a.title, 500);
      const content = cleanStr(a.content, 50000);
      if (!title) throw makeError('VALIDATION_ERROR', 'title is required');
      if (!content) throw makeError('VALIDATION_ERROR', 'content is required');
      const folderId = cleanStr(a.folder_id, 200) || 'root';
      const project = cleanStr(a.project, 200);
      const scope = cleanStr(a.scope, 50) || (project ? 'project' : 'global');
      const tags = arr(a.tags).slice(0, 30);
      const metadata = {
        ...(a.metadata && typeof a.metadata === 'object' ? a.metadata : {}),
        project: project || a.metadata?.project || null,
        scope,
        memory_type: cleanStr(a.memory_type, 100) || a.metadata?.memory_type || 'general',
        source: cleanStr(a.source, 200) || a.metadata?.source || 'mcp',
        confidence: cleanStr(a.confidence, 50) || a.metadata?.confidence || 'medium',
      };
      const row = {
        id: uid(), user_id: userId, folder_id: folderId,
        item_type: 'memory', title, content,
        tags, notes: cleanStr(a.notes, 10000), source_url: cleanStr(a.source_url, 2000),
        metadata, is_favorite: !!a.is_favorite,
        created_at: t, updated_at: t, deleted_at: null,
      };
      const { data, error } = await sb.from('library_items').insert(row).select('*').single();
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      await safeInsertVersion(sb, userId, data, 'create');
      return { ok: true, memory: normalizeMemoryRow(data) };
    }

    case 'get_memory': {
      const id = cleanStr(a.id, 200);
      if (!id) throw makeError('VALIDATION_ERROR', 'id is required');
      const { data, error } = await sb.from('library_items').select('*')
        .eq('id', id).eq('user_id', userId).is('deleted_at', null).maybeSingle();
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      if (!data) throw makeError('NOT_FOUND', 'Memory not found');
      return { memory: normalizeMemoryRow(data) };
    }

    case 'list_memories':
    case 'search_memories': {
      const q = cleanStr(a.query || a.q, 500);
      const project = cleanStr(a.project, 200);
      const scope = cleanStr(a.scope, 50);
      const tag = cleanStr(a.tag, 100);
      const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 100);
      const includeNotes = a.include_notes !== false;
      const includeResearch = a.include_research === true;

      let query = sb.from('library_items').select('*').eq('user_id', userId).is('deleted_at', null);
      if (name === 'list_memories' && !includeResearch && !includeNotes) {
        query = query.eq('item_type', 'memory');
      } else if (name === 'list_memories') {
        // list_memories defaults to memory type
        query = query.in('item_type', includeResearch ? ['memory','research','report','note'] : ['memory']);
      } else {
        // search_memories: search across knowledge types
        const types = ['memory','note','research','report','strategy','idea','resource','template','product_asset','document','spreadsheet','presentation'];
        query = query.in('item_type', types);
      }
      if (tag) query = query.contains('tags', [tag]);
      if (project) query = query.contains('metadata', { project });
      if (scope) query = query.contains('metadata', { scope });
      // Overfetch a bit for local ranking; still scoped by user and filters.
      const { data, error } = await query.order('updated_at', { ascending: false }).limit(Math.max(limit, 50));
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      let items = (data || []).map(normalizeMemoryRow);
      if (q) {
        items = items.map(it => ({ ...it, _score: scoreMatch(q, it) }))
          .filter(it => it._score > 0)
          .sort((a,b) => b._score - a._score || (b.updated_at||0)-(a.updated_at||0));
      }
      const out = items.slice(0, limit).map(({ _score, ...rest }) => (q ? { ...rest, score: _score } : rest));
      return { count: out.length, items: out, query: q || null, filters: { project: project || null, scope: scope || null, tag: tag || null } };
    }

    case 'update_memory': {
      const id = cleanStr(a.id, 200);
      if (!id) throw makeError('VALIDATION_ERROR', 'id is required');
      const { data: existing, error: getErr } = await sb.from('library_items').select('*')
        .eq('id', id).eq('user_id', userId).is('deleted_at', null).maybeSingle();
      if (getErr) throw makeError('DEPENDENCY_ERROR', getErr.message);
      if (!existing) throw makeError('NOT_FOUND', 'Memory not found');
      const patch = { updated_at: now() };
      if (a.title !== undefined) patch.title = cleanStr(a.title, 500);
      if (a.content !== undefined) patch.content = cleanStr(a.content, 50000);
      if (a.notes !== undefined) patch.notes = cleanStr(a.notes, 10000);
      if (a.tags !== undefined) patch.tags = arr(a.tags).slice(0,30);
      if (a.source_url !== undefined) patch.source_url = cleanStr(a.source_url, 2000);
      if (a.folder_id !== undefined) patch.folder_id = cleanStr(a.folder_id, 200) || 'root';
      if (a.is_favorite !== undefined) patch.is_favorite = !!a.is_favorite;
      const meta = { ...(existing.metadata || {}) };
      if (a.project !== undefined) meta.project = cleanStr(a.project, 200) || null;
      if (a.scope !== undefined) meta.scope = cleanStr(a.scope, 50) || meta.scope || 'global';
      if (a.memory_type !== undefined) meta.memory_type = cleanStr(a.memory_type, 100);
      if (a.confidence !== undefined) meta.confidence = cleanStr(a.confidence, 50);
      if (a.metadata && typeof a.metadata === 'object') Object.assign(meta, a.metadata);
      patch.metadata = meta;
      const { data, error } = await sb.from('library_items').update(patch)
        .eq('id', id).eq('user_id', userId).select('*').single();
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      const version = await safeInsertVersion(sb, userId, data, 'update');
      return { ok: true, memory: normalizeMemoryRow(data), version };
    }

    case 'delete_memory': {
      const id = cleanStr(a.id, 200);
      if (!id) throw makeError('VALIDATION_ERROR', 'id is required');
      const { data, error } = await sb.from('library_items')
        .update({ deleted_at: now(), updated_at: now() })
        .eq('id', id).eq('user_id', userId).is('deleted_at', null).select('id').maybeSingle();
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      if (!data) throw makeError('NOT_FOUND', 'Memory not found');
      return { ok: true, id, deleted: true };
    }

    case 'find_duplicate_knowledge': {
      const title = cleanStr(a.title, 500);
      const content = cleanStr(a.content, 50000);
      const threshold = Math.min(Math.max(Number(a.threshold) || 0.45, 0.1), 0.95);
      if (!title && !content) throw makeError('VALIDATION_ERROR', 'title or content is required');
      const { data, error } = await sb.from('library_items').select('*').eq('user_id', userId).is('deleted_at', null).limit(200);
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      const needle = (title + ' ' + content).toLowerCase();
      const needleTerms = new Set(needle.split(/\W+/).filter(t => t.length > 2));
      const scored = (data || []).map(item => {
        const hay = [item.title, item.content, (item.tags||[]).join(' ')].join(' ').toLowerCase();
        const terms = new Set(hay.split(/\W+/).filter(t => t.length > 2));
        let inter = 0;
        for (const t of needleTerms) if (terms.has(t)) inter++;
        const union = new Set([...needleTerms, ...terms]).size || 1;
        const jaccard = inter / union;
        const titleBonus = title && item.title && item.title.toLowerCase().trim() === title.toLowerCase().trim() ? 0.5 : 0;
        return { item: normalizeMemoryRow(item), similarity: Math.min(1, jaccard + titleBonus) };
      }).filter(x => x.similarity >= threshold).sort((a,b)=>b.similarity-a.similarity).slice(0, 10);
      return { count: scored.length, duplicates: scored.map(s => ({ similarity: Number(s.similarity.toFixed(3)), ...s.item })) };
    }

    case 'consolidate_knowledge': {
      const targetId = cleanStr(a.target_id, 200);
      const sourceIds = arr(a.source_ids).map(s=>cleanStr(s,200)).filter(Boolean);
      if (!targetId) throw makeError('VALIDATION_ERROR', 'target_id is required');
      if (!sourceIds.length) throw makeError('VALIDATION_ERROR', 'source_ids is required');
      const ids = [targetId, ...sourceIds];
      const { data, error } = await sb.from('library_items').select('*').eq('user_id', userId).in('id', ids).is('deleted_at', null);
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      const target = (data||[]).find(x=>x.id===targetId);
      if (!target) throw makeError('NOT_FOUND', 'Target item not found');
      const sources = (data||[]).filter(x=>sourceIds.includes(x.id));
      const mergedContent = [target.content || '', '', '## Consolidated notes', ...sources.map(s => `### From ${s.title} (${s.id})\n${s.content || ''}`)].join('\n').slice(0, 50000);
      const mergedTags = [...new Set([...(target.tags||[]), ...sources.flatMap(s=>s.tags||[])])].slice(0,50);
      const meta = { ...(target.metadata||{}), consolidated_from: [...new Set([...(target.metadata?.consolidated_from||[]), ...sourceIds])], consolidated_at: now() };
      const { data: updated, error: upErr } = await sb.from('library_items').update({ content: mergedContent, tags: mergedTags, metadata: meta, updated_at: now() })
        .eq('id', targetId).eq('user_id', userId).select('*').single();
      if (upErr) throw makeError('DEPENDENCY_ERROR', upErr.message);
      await safeInsertVersion(sb, userId, updated, 'consolidate');
      // Soft-delete source items after consolidation
      for (const sid of sourceIds) {
        await sb.from('library_items').update({ deleted_at: now(), updated_at: now() }).eq('id', sid).eq('user_id', userId);
      }
      return { ok: true, target: normalizeMemoryRow(updated), consolidated_source_ids: sourceIds };
    }

    case 'get_knowledge_history': {
      const itemId = cleanStr(a.item_id || a.id, 200);
      if (!itemId) throw makeError('VALIDATION_ERROR', 'item_id is required');
      const { data, error } = await sb.from('knowledge_versions').select('*')
        .eq('user_id', userId).eq('item_id', itemId).order('version_no', { ascending: false }).limit(50);
      if (error) {
        // table may not exist yet
        return { item_id: itemId, versions: [], warning: 'knowledge_versions table unavailable. Run schema_v40_memory_research.sql.' };
      }
      return { item_id: itemId, count: (data||[]).length, versions: data || [] };
    }

    case 'export_knowledge': {
      const format = cleanStr(a.format, 20) || 'json';
      const project = cleanStr(a.project, 200);
      const type = cleanStr(a.item_type, 50);
      let query = sb.from('library_items').select('*').eq('user_id', userId).is('deleted_at', null).order('updated_at', { ascending: false }).limit(500);
      if (type) query = query.eq('item_type', type);
      if (project) query = query.contains('metadata', { project });
      const { data, error } = await query;
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      const items = (data||[]).map(normalizeMemoryRow);
      if (format === 'jsonl') {
        return { format: 'jsonl', count: items.length, content: items.map(i=>JSON.stringify(i)).join('\n') };
      }
      if (format === 'markdown') {
        const md = items.map(i => `# ${i.title}\n\n- Type: ${i.item_type}\n- Project: ${i.project || ''}\n- Updated: ${new Date(i.updated_at||0).toISOString()}\n- Tags: ${(i.tags||[]).join(', ')}\n\n${i.content || ''}\n`).join('\n---\n\n');
        return { format: 'markdown', count: items.length, content: md };
      }
      return { format: 'json', count: items.length, items };
    }

    // ── Market intelligence ──────────────────────────────────
    case 'start_market_research': {
      const query = cleanStr(a.query, 1000);
      if (!query) throw makeError('VALIDATION_ERROR', 'query is required');
      const scope = cleanStr(a.scope, 50) || 'market';
      const depth = cleanStr(a.depth, 20) || 'deep';
      const sources = arr(a.sources).slice(0, 30);
      const jobId = uid();
      const job = {
        id: jobId,
        user_id: userId,
        query,
        scope,
        depth,
        status: 'running',
        sources: sources.length ? sources : ['public_web','competitor_sites','marketplaces','social_public'],
        config: { requested_by: 'mcp', approval_required_for_raw_bulk: true, ...(a.config || {}) },
        result_summary: '',
        report_item_id: null,
        error: '',
        created_at: t,
        updated_at: t,
        completed_at: null,
      };

      // Try to persist job (table may not exist yet)
      let jobPersisted = false;
      try {
        const { error } = await sb.from('research_jobs').insert(job);
        jobPersisted = !error;
      } catch (_) {}

      // Collect evidence using safe public-web fetch connector (best-effort)
      const evidence = [];
      const urls = arr(a.urls).slice(0, 10);
      for (const url of urls) {
        try {
          const res = await fetch(url, { headers: { 'user-agent': 'RoysDigitalLibrary/1.0 (+market-research)' }, signal: AbortSignal.timeout(12000) });
          const contentType = res.headers.get('content-type') || '';
          const text = contentType.includes('text') || contentType.includes('json') || contentType.includes('html')
            ? (await res.text()).slice(0, 15000) : '';
          evidence.push({
            source_type: 'web',
            source_name: new URL(url).hostname,
            source_url: url,
            query,
            title: (text.match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1] || url).trim(),
            excerpt: text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500),
            content: text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 5000),
            evidence_type: 'observation',
            confidence: 'medium',
            metadata: { http_status: res.status, content_type: contentType, fetched_at: new Date().toISOString() },
            collected_at: now(),
          });
        } catch (e) {
          evidence.push({
            source_type: 'web', source_name: 'fetch_error', source_url: url, query,
            title: 'Fetch failed', excerpt: String(e.message).slice(0, 300), content: '',
            evidence_type: 'observation', confidence: 'low',
            metadata: { error: String(e.message) }, collected_at: now(),
          });
        }
      }

      // Store evidence only if explicitly approved
      let evidenceSaved = 0;
      const saveRaw = a.save_raw_evidence === true;
      if (saveRaw && evidence.length) {
        for (const ev of evidence) {
          try {
            const row = { id: uid(), user_id: userId, job_id: jobId, ...ev, created_at: now(), updated_at: now(), deleted_at: null };
            const { error } = await sb.from('research_evidence').insert(row);
            if (!error) evidenceSaved++;
          } catch (_) {}
        }
      }

      // Create a report item (auto-saved completed research report/structured conclusion)
      const reportTitle = `Research: ${query}`.slice(0, 120);
      const reportContent = [
        `# Market Research Report`,
        ``,
        `## Query`,
        query,
        ``,
        `## Scope / Depth`,
        `- Scope: ${scope}`,
        `- Depth: ${depth}`,
        `- Status: completed (structured draft; validate critical claims)`,
        ``,
        `## Planned sources`,
        ...(job.sources.length ? job.sources : ['public web']).map(s=>`- ${s}`),
        ``,
        `## Evidence summary`,
        evidence.length ? evidence.map((ev,i)=>`- [${i+1}] ${ev.title} (${ev.source_url}) — ${ev.excerpt.slice(0,180)}`).join('\n') : '- No URLs fetched. Use MCP/REST connectors or add manual evidence.',
        ``,
        `## Findings (to validate)`,
        `- `,
        ``,
        `## Customer pain points / language`,
        `- `,
        ``,
        `## Competitor / offer observations`,
        `- `,
        ``,
        `## Opportunities / gaps`,
        `- `,
        ``,
        `## Recommendations`,
        `- `,
        ``,
        `## Audit`,
        `- Job ID: ${jobId}`,
        `- Created: ${new Date(t).toISOString()}`,
        `- Raw evidence saved: ${saveRaw ? `yes (${evidenceSaved})` : 'no (approval not granted)'}`,
        `- Note: Distinguish observed facts from estimates. Never invent sales/revenue figures.`,
      ].join('\n');

      const reportRow = {
        id: uid(), user_id: userId, folder_id: cleanStr(a.folder_id, 200) || 'root',
        item_type: 'research', title: reportTitle, content: reportContent,
        tags: ['research', scope, depth, 'market-intelligence'].slice(0,20),
        notes: cleanStr(a.notes, 5000),
        source_url: urls[0] || '',
        metadata: {
          kind: 'market_research_report',
          job_id: jobId,
          query, scope, depth,
          sources: job.sources,
          urls,
          evidence_count: evidence.length,
          raw_evidence_saved: saveRaw,
          evidence_saved_count: evidenceSaved,
          created_by: 'mcp',
          status: 'completed',
        },
        is_favorite: false,
        created_at: t, updated_at: t, deleted_at: null,
      };
      const { data: report, error: reportErr } = await sb.from('library_items').insert(reportRow).select('*').single();
      if (reportErr) throw makeError('DEPENDENCY_ERROR', reportErr.message);
      await safeInsertVersion(sb, userId, report, 'create');

      // Update job
      if (jobPersisted) {
        try {
          await sb.from('research_jobs').update({
            status: 'completed', result_summary: `Collected ${evidence.length} evidence items; report ${report.id}`,
            report_item_id: report.id, updated_at: now(), completed_at: now(),
          }).eq('id', jobId).eq('user_id', userId);
        } catch (_) {}
      }

      return {
        ok: true,
        job: { ...job, status: 'completed', report_item_id: report.id, persisted: jobPersisted },
        report: normalizeMemoryRow(report),
        evidence_collected: evidence.map(({ content, ...e }) => ({ ...e, content_preview: (content||'').slice(0, 300) })),
        evidence_saved_count: evidenceSaved,
        note: saveRaw ? 'Raw evidence saved (explicit approval).' : 'Raw evidence was NOT saved (no explicit approval). Only the structured report was saved.',
      };
    }

    case 'get_market_research_report': {
      const id = cleanStr(a.id || a.report_id, 200);
      if (!id) throw makeError('VALIDATION_ERROR', 'id is required');
      const { data, error } = await sb.from('library_items').select('*')
        .eq('id', id).eq('user_id', userId).is('deleted_at', null).maybeSingle();
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      if (!data) throw makeError('NOT_FOUND', 'Report not found');
      return { report: normalizeMemoryRow(data) };
    }

    case 'list_market_research_reports': {
      const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 100);
      const q = cleanStr(a.query, 500);
      let query = sb.from('library_items').select('*').eq('user_id', userId).is('deleted_at', null)
        .in('item_type', ['research','report']).order('updated_at', { ascending: false }).limit(limit);
      if (q) query = query.or(`title.ilike.%${q.replace(/[%_]/g, m=>`\\${m}`)}%,content.ilike.%${q.replace(/[%_]/g, m=>`\\${m}`)}%`);
      const { data, error } = await query;
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      return { count: (data||[]).length, reports: (data||[]).map(normalizeMemoryRow) };
    }

    case 'save_market_research_report': {
      const title = cleanStr(a.title, 500) || `Research report ${new Date().toISOString().slice(0,10)}`;
      const content = cleanStr(a.content, 100000);
      if (!content) throw makeError('VALIDATION_ERROR', 'content is required');
      const row = {
        id: uid(), user_id: userId, folder_id: cleanStr(a.folder_id, 200) || 'root',
        item_type: cleanStr(a.item_type, 30) || 'research',
        title, content,
        tags: arr(a.tags).slice(0,30),
        notes: cleanStr(a.notes, 10000),
        source_url: cleanStr(a.source_url, 2000),
        metadata: { kind: 'market_research_report', ...(a.metadata && typeof a.metadata === 'object' ? a.metadata : {}), saved_by: 'mcp' },
        is_favorite: !!a.is_favorite,
        created_at: t, updated_at: t, deleted_at: null,
      };
      const { data, error } = await sb.from('library_items').insert(row).select('*').single();
      if (error) throw makeError('DEPENDENCY_ERROR', error.message);
      await safeInsertVersion(sb, userId, data, 'create');
      return { ok: true, report: normalizeMemoryRow(data) };
    }

    case 'add_research_evidence': {
      // Requires explicit approval flag to save raw/bulk evidence
      if (a.approved !== true) {
        return { ok: false, approval_required: true, message: 'Raw/bulk evidence is not saved without explicit approval. Re-call with approved=true.' };
      }
      const row = {
        id: uid(), user_id: userId,
        job_id: cleanStr(a.job_id, 200) || null,
        source_type: cleanStr(a.source_type, 50) || 'web',
        source_name: cleanStr(a.source_name, 200),
        source_url: cleanStr(a.source_url, 2000),
        query: cleanStr(a.query, 1000),
        title: cleanStr(a.title, 500),
        excerpt: cleanStr(a.excerpt, 2000),
        content: cleanStr(a.content, 50000),
        evidence_type: cleanStr(a.evidence_type, 50) || 'observation',
        confidence: cleanStr(a.confidence, 20) || 'medium',
        metadata: (a.metadata && typeof a.metadata === 'object') ? a.metadata : {},
        collected_at: Number(a.collected_at) || t,
        created_at: t, updated_at: t, deleted_at: null,
      };
      try {
        const { data, error } = await sb.from('research_evidence').insert(row).select('*').single();
        if (error) return { ok: false, error: error.message, hint: 'Run schema_v40_memory_research.sql if the table is missing.' };
        return { ok: true, evidence: data };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'list_research_evidence': {
      const jobId = cleanStr(a.job_id, 200);
      const limit = Math.min(Math.max(Number(a.limit) || 20, 1), 100);
      let query = sb.from('research_evidence').select('*').eq('user_id', userId).is('deleted_at', null).order('updated_at', { ascending: false }).limit(limit);
      if (jobId) query = query.eq('job_id', jobId);
      try {
        const { data, error } = await query;
        if (error) return { ok: false, error: error.message, evidence: [] };
        return { count: (data||[]).length, evidence: data || [] };
      } catch (e) {
        return { ok: false, error: e.message, evidence: [] };
      }
    }

    default:
      return null; // not handled
  }
}
