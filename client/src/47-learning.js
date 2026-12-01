/**
 * 知识管家 · 独立学习脉络图（展示层）
 *
 * 依赖：构建作用域里的 React；KBUI 仅用于可选的文案翻译。
 * 边界：不读取 KBApi、不请求网络、不修改学习线。所有数据与打开动作都由 props 注入。
 * 集成：KBLearning.Graph；DTO 与回调见 docs/LEARNING-UI.md。
 */
var KBLearning = (function () {
  'use strict';

  var h = React.createElement;
  var useState = React.useState;
  var useRef = React.useRef;
  var STATUS = {
    not_started: '未开始',
    learning: '学习中',
    review: '待复习',
    mastered: '已掌握'
  };
  var TRAINING_STATUS = {
    complete: '联合训练已完成',
    partial: '联合训练部分完成',
    failed: '联合训练未应用',
    rolled_back: '联合训练已回滚',
    pending: '联合训练待确认'
  };
  var CHANGE_STATUS = {
    applied: '已应用',
    failed: '应用失败',
    rolled_back: '已回滚',
    pending: '待确认',
    skipped: '未执行'
  };
  var EVIDENCE_KIND = {
    training: '训练证据',
    note: '笔记',
    citation: '引用',
    pdf: 'PDF'
  };

  function T(key, fallback) {
    if (typeof KBUI !== 'undefined' && KBUI && typeof KBUI.t === 'function') {
      return KBUI.t(key, fallback);
    }
    return fallback;
  }

  function text(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback || '';
    return String(value);
  }

  function array(value) {
    return Array.isArray(value) ? value : [];
  }

  function token(value, fallback) {
    var normalized = text(value, fallback || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    return normalized || fallback || '';
  }

  function status(value) {
    var key = token(value, 'not_started');
    if (key === 'in_progress' || key === 'active') key = 'learning';
    if (key === 'needs_review' || key === 'due_review') key = 'review';
    if (key === 'done' || key === 'complete') key = 'mastered';
    return STATUS[key] ? key : 'not_started';
  }

  function statusText(value) {
    var key = status(value);
    return STATUS[key] || text(value, STATUS.not_started);
  }

  function changeStatus(value) {
    var key = token(value, 'pending');
    return CHANGE_STATUS[key] ? key : 'pending';
  }

  function trainingStatus(value) {
    var key = token(value, 'pending');
    if (key === 'success' || key === 'applied') key = 'complete';
    if (key === 'partial_failure' || key === 'partially_applied') key = 'partial';
    if (key === 'rollback' || key === 'reverted') key = 'rolled_back';
    return TRAINING_STATUS[key] ? key : 'pending';
  }

  function evidenceKind(value) {
    var key = token(value, 'training');
    if (key === 'reference' || key === 'citation_pdf') key = 'citation';
    if (key === 'score' || key === 'example') key = 'pdf';
    return EVIDENCE_KIND[key] ? key : 'training';
  }

  function normalizePattern(raw) {
    var source = raw && typeof raw === 'object' ? raw : {};
    return Object.assign({}, source, {
      id: text(source.id, 'pattern'),
      title: text(source.title, T('learning.pattern.untitled', '未命名 practical pattern')),
      description: text(source.description, ''),
      meta: text(source.meta, '')
    });
  }

  function normalizeRelation(raw) {
    var source = raw && typeof raw === 'object' ? raw : {};
    if (typeof raw === 'string') source = { type: raw, label: raw };
    var type = token(source.type, 'direct');
    return {
      type: type,
      label: text(source.label, type === 'derived' ? '派生关联' : '直接训练')
    };
  }

  function normalizeEvidence(raw, index) {
    var source = raw && typeof raw === 'object' ? raw : {};
    var kind = evidenceKind(source.kind);
    return Object.assign({}, source, {
      id: text(source.id, 'evidence-' + (index + 1)),
      kind: kind,
      label: text(source.label, EVIDENCE_KIND[kind]),
      detail: text(source.detail, '')
    });
  }

  function normalizeDomains(rawDomains) {
    var used = {};
    return array(rawDomains).map(function (raw, index) {
      var source = raw && typeof raw === 'object' ? raw : {};
      var baseId = text(source.id, 'domain-' + (index + 1));
      var id = baseId;
      var suffix = 2;
      while (used[id]) {
        id = baseId + '-' + suffix;
        suffix += 1;
      }
      used[id] = true;
      var progressSource = token(source.progressSource, 'direct') === 'derived' ? 'derived' : 'direct';
      return Object.assign({}, source, {
        id: id,
        label: text(source.label, T('learning.domain.untitled', '未命名学习域') + ' ' + (index + 1)),
        status: status(source.status),
        summary: text(source.summary, ''),
        progressSource: progressSource,
        progressLabel: text(source.progressLabel, ''),
        relation: normalizeRelation(source.relation),
        evidence: array(source.evidence).map(normalizeEvidence)
      });
    });
  }

  function normalizeTraining(raw, domains) {
    if (!raw || typeof raw !== 'object') return null;
    var overall = trainingStatus(raw.status);
    var changes = array(raw.changes).map(function (rawChange, index) {
      var source = rawChange && typeof rawChange === 'object' ? rawChange : {};
      var domainId = text(source.domainId, '');
      var domain = domains.find(function (item) { return item.id === domainId; });
      return Object.assign({}, source, {
        id: text(source.id, 'change-' + (index + 1)),
        domainId: domainId,
        label: text(source.label, domain ? domain.label : T('learning.domain.unknown', '未知学习域')),
        from: source.from === undefined || source.from === null ? '' : status(source.from),
        to: source.to === undefined || source.to === null ? '' : status(source.to),
        status: changeStatus(source.status),
        message: text(source.message, '')
      });
    });
    return Object.assign({}, raw, {
      title: text(raw.title, T('learning.training.title', '联合训练结果')),
      status: overall,
      summary: text(raw.summary, TRAINING_STATUS[overall]),
      changes: changes
    });
  }

  function StatusBadge(props) {
    var value = status(props.status);
    return h(
      'span',
      { className: 'kb-learning-badge kb-learning-status-' + value },
      T('learning.status.' + value, STATUS[value])
    );
  }

  function progressText(domain) {
    var base = domain.progressSource === 'derived'
      ? T('learning.progress.derived', '派生进度')
      : T('learning.progress.direct', '直接训练进度');
    return domain.progressLabel ? base + ' · ' + domain.progressLabel : base;
  }

  function positionAt(index, count) {
    var angle = (-90 + index * 360 / Math.max(count, 1)) * Math.PI / 180;
    return {
      x: 500 + Math.cos(angle) * 350,
      y: 310 + Math.sin(angle) * 220
    };
  }

  function nodeStyle(position, expanded) {
    if (expanded) return undefined;
    return {
      left: position.x / 10 + '%',
      top: position.y / 6.2 + '%'
    };
  }

  function renderLegend() {
    return h(
      'div',
      { className: 'kb-learning-legend', 'aria-label': T('learning.legend', '图例') },
      h(
        'div',
        { className: 'kb-learning-legend-statuses' },
        Object.keys(STATUS).map(function (key) {
          return h(StatusBadge, { key: key, status: key });
        })
      ),
      h(
        'div',
        { className: 'kb-learning-legend-relations' },
        h('span', { className: 'kb-learning-line-sample kb-learning-line-direct', 'aria-hidden': 'true' }),
        h('span', null, T('learning.relation.direct', '直接关系')),
        h('span', { className: 'kb-learning-line-sample kb-learning-line-derived', 'aria-hidden': 'true' }),
        h('span', null, T('learning.relation.derived', '派生关系'))
      )
    );
  }

  function renderPattern(pattern, onSelectPattern) {
    var children = [
      h('span', { key: 'kind', className: 'kb-learning-pattern-kind' }, 'practical pattern'),
      h('strong', { key: 'title' }, pattern.title),
      pattern.description ? h('span', { key: 'description', className: 'kb-learning-pattern-description' }, pattern.description) : null,
      pattern.meta ? h('span', { key: 'meta', className: 'kb-learning-pattern-meta' }, pattern.meta) : null
    ];
    var className = 'kb-learning-pattern';
    if (typeof onSelectPattern === 'function') {
      return h(
        'button',
        {
          type: 'button',
          className: className + ' kb-learning-is-actionable',
          'data-pattern-id': pattern.id,
          onClick: function () { onSelectPattern(pattern); }
        },
        children
      );
    }
    return h('div', { className: className, 'data-pattern-id': pattern.id }, children);
  }

  function renderEvidence(props, pattern, domain) {
    var evidence = domain.evidence;
    return h(
      'section',
      {
        className: 'kb-learning-detail',
        'aria-label': domain.label + ' · ' + T('learning.evidence.title', '训练证据'),
        'aria-live': 'polite'
      },
      h(
        'div',
        { className: 'kb-learning-detail-head' },
        h('h3', null, domain.label + ' · ' + T('learning.evidence.title', '训练证据')),
        h(StatusBadge, { status: domain.status })
      ),
      h('p', { className: 'kb-learning-detail-meta' }, progressText(domain) + ' · ' + domain.relation.label),
      domain.summary ? h('p', { className: 'kb-learning-detail-summary' }, domain.summary) : null,
      evidence.length ? h(
        'ul',
        { className: 'kb-learning-evidence-list' },
        evidence.map(function (item) {
          var callback = null;
          if (item.kind === 'note' && typeof props.onOpenNote === 'function') callback = props.onOpenNote;
          else if (item.kind === 'citation' && typeof props.onOpenCitation === 'function') callback = props.onOpenCitation;
          else if (item.kind === 'pdf' && typeof props.onOpenPdf === 'function') callback = props.onOpenPdf;
          else if (typeof props.onOpenEvidence === 'function') callback = props.onOpenEvidence;
          var context = { pattern: pattern, domain: domain, kind: item.kind };
          var content = [
            h('span', { key: 'kind', className: 'kb-learning-evidence-kind' }, T('learning.evidence.' + item.kind, EVIDENCE_KIND[item.kind])),
            h('span', { key: 'label', className: 'kb-learning-evidence-label' }, item.label),
            item.detail ? h('span', { key: 'detail', className: 'kb-learning-evidence-detail' }, item.detail) : null
          ];
          return h(
            'li',
            { key: item.id },
            callback ? h(
              'button',
              {
                type: 'button',
                className: 'kb-learning-evidence kb-learning-is-actionable',
                'data-evidence-id': item.id,
                'data-evidence-kind': item.kind,
                onClick: function () { callback(item, context); }
              },
              content
            ) : h(
              'div',
              {
                className: 'kb-learning-evidence',
                'data-evidence-id': item.id,
                'data-evidence-kind': item.kind
              },
              content
            )
          );
        })
      ) : h('p', { className: 'kb-learning-detail-empty' }, T('learning.evidence.empty', '这个学习域还没有训练证据。'))
    );
  }

  function renderTraining(training) {
    if (!training) return null;
    return h(
      'section',
      {
        className: 'kb-learning-training kb-learning-training-' + training.status,
        'data-training-status': training.status,
        'aria-label': training.title,
        'aria-live': 'polite'
      },
      h('h3', null, training.title),
      h('p', { className: 'kb-learning-training-summary', role: 'status' }, training.summary),
      training.changes.length ? h(
        'ul',
        { className: 'kb-learning-change-list' },
        training.changes.map(function (change) {
          var transition = change.from && change.to
            ? statusText(change.from) + (change.to !== change.from ? ' → ' + statusText(change.to) : '')
            : (change.from || change.to
              ? statusText(change.from || change.to)
              : T('learning.training.no_transition', '状态未变化'));
          return h(
            'li',
            {
              key: change.id,
              className: 'kb-learning-change kb-learning-change-' + change.status,
              'data-change-domain': change.domainId,
              'data-change-status': change.status
            },
            h(
              'div',
              { className: 'kb-learning-change-head' },
              h('strong', null, change.label),
              h('span', { className: 'kb-learning-change-transition' }, transition),
              h('span', { className: 'kb-learning-change-status' }, T('learning.change.' + change.status, CHANGE_STATUS[change.status]))
            ),
            change.message ? h('p', { className: 'kb-learning-change-message' }, change.message) : null
          );
        })
      ) : null
    );
  }

  function renderEmpty(props, pattern) {
    var title = props.title || T('learning.title', '学习脉络');
    var message = props.emptyMessage || (pattern
      ? T('learning.empty.domains', '这个 practical pattern 还没有关联学习域。')
      : T('learning.empty', '还没有可显示的学习脉络。'));
    return h(
      'section',
      { className: 'kb-learning ' + text(props.className, ''), 'aria-label': title },
      h('div', { className: 'kb-learning-empty', role: 'status' },
        h('h2', null, pattern ? pattern.title : title),
        h('p', null, message)
      )
    );
  }

  // ---------- 真实 API DTO 适配（纯函数，便于测试） ----------
  //
  // daemon 的 /learning/* DTO（Domain / Concept / DomainProgress / TrainingEvent）
  // 在这里收敛成 Graph 的展示 DTO；网络请求与撤销动作在 30-data.js 的视图里，
  // 组件本身仍然不读 KBApi、不发请求。

  var LEVEL_TO_STATUS = {
    unassessed: 'not_started',
    introduced: 'learning',
    developing: 'learning',
    practicing: 'review',
    secure: 'mastered',
    mastered: 'mastered'
  };
  var RELATION_LABEL = {
    part_of: '组成关系',
    prerequisite: '前置关系',
    related: '相关关系',
    instantiates: '实例化',
    assesses: '测评',
    trains_with: '联合训练'
  };

  function percent(score) {
    var number = Number(score);
    if (!isFinite(number)) return '—';
    return Math.round(Math.max(0, Math.min(1, number)) * 100) + '%';
  }

  function statusFromScore(score, level) {
    var key = token(level, '');
    if (LEVEL_TO_STATUS[key]) return LEVEL_TO_STATUS[key];
    var number = Number(score);
    if (!isFinite(number)) return 'not_started';
    if (number >= 0.95) return 'mastered';
    if (number >= 0.75) return 'review';
    if (number >= 0.25) return 'learning';
    return 'not_started';
  }

  function relationLabel(type) {
    var key = token(type, '');
    return RELATION_LABEL[key] || text(type, '直接训练');
  }

  function baseEvidence(kind, id, label, detail, extra) {
    return Object.assign({ id: id, kind: kind, label: label, detail: detail }, extra || {});
  }

  /** 训练事件 evidence JSON → 可点击的笔记/PDF/引用/训练证据。 */
  function evidenceFromRaw(raw, event, index) {
    if (!raw) return [];
    if (Array.isArray(raw)) {
      var collected = [];
      raw.forEach(function (item, i) {
        collected = collected.concat(evidenceFromRaw(item, event, index + '-' + i));
      });
      return collected;
    }
    var eventId = event && event.event_id ? event.event_id : 'event';
    var kind = event && event.kind ? event.kind : 'training';
    if (typeof raw === 'string') {
      return [baseEvidence('training', 'evt-' + eventId + '-' + index, raw, eventId)];
    }
    if (typeof raw !== 'object') return [];
    var noteId = raw.note_id || raw.noteId;
    var docId = raw.doc_id || raw.docId || raw.document_id;
    var slug = raw.slug || raw.doc_slug;
    var bookPage = raw.book_page || raw.bookPage || raw.page;
    var pdfPage = raw.pdf_page || raw.pdfPage;
    if (noteId) {
      return [baseEvidence('note', 'note-' + noteId + '-' + eventId, text(raw.label, '笔记 ' + noteId), text(raw.detail, raw.title || raw.quote || ''), {
        noteId: String(noteId),
        eventId: eventId
      })];
    }
    if (docId || slug) {
      var page = text(bookPage, '') || text(pdfPage, '');
      var evidenceKind = page ? 'pdf' : 'citation';
      return [baseEvidence(evidenceKind, 'doc-' + (docId || slug) + '-' + eventId, text(raw.label, text(raw.title, slug || docId)), text(raw.detail, page ? '书页 ' + page : ''), {
        docId: docId ? String(docId) : '',
        slug: slug ? String(slug) : '',
        bookPage: bookPage || '',
        pdfPage: pdfPage || '',
        title: text(raw.title, ''),
        eventId: eventId
      })];
    }
    var summary = raw.summary || raw.quote || raw.text || raw.detail;
    if (!summary) return [];
    return [baseEvidence('training', 'evt-' + eventId + '-' + index, String(summary), kind + ' · ' + eventId)];
  }

  function conceptEvidence(concept) {
    var metadata = concept && concept.metadata && typeof concept.metadata === 'object' ? concept.metadata : {};
    var out = evidenceFromRaw(metadata.evidence, { event_id: concept.concept_id, kind: 'concept' }, 'c');
    if (metadata.sources && metadata.sources.length) {
      array(metadata.sources).forEach(function (source, index) {
        out = out.concat(evidenceFromRaw({ slug: String(source).split('#')[0], label: String(source), book_page: String(source).indexOf('#p') >= 0 ? String(source).split('#p')[1] : '' }, { event_id: concept.concept_id, kind: 'citation' }, 's' + index));
      });
    }
    if (metadata.note_id || metadata.doc_id || metadata.slug) {
      out = out.concat(evidenceFromRaw(metadata, { event_id: concept.concept_id, kind: 'concept' }, 'm'));
    }
    return out;
  }

  function domainEvents(events, domainId) {
    return array(events).filter(function (event) {
      var source = event && event.source && typeof event.source === 'object' ? event.source : {};
      return source.domain_id === domainId;
    });
  }

  function adaptEvent(event) {
    var source = event && event.source && typeof event.source === 'object' ? event.source : {};
    var evidence = evidenceFromRaw(event && event.evidence, event, 'e');
    return {
      id: text(event && event.event_id, ''),
      kind: text(event && event.kind, 'practice'),
      conceptId: text(event && event.concept_id, ''),
      domainId: text(source.domain_id, ''),
      lineId: text(source.line_id, ''),
      occurredAt: text(event && (event.occurred_at || event.created_at), ''),
      reversedBy: text(event && event.reversed_by, ''),
      reverses: text(event && event.reverses_event_id, ''),
      evidence: evidence
    };
  }

  /**
   * 领域 DTO + 派生进度 + 成员概念 + 事件 → Graph 的 domain DTO。
   * progress 来自 GET /learning/domains/{id}/progress 或 graph.domain_progress。
   */
  function adaptDomain(domain, options) {
    var opts = options || {};
    var source = domain && typeof domain === 'object' ? domain : {};
    var progress = opts.progress && typeof opts.progress === 'object' ? opts.progress : null;
    var concepts = array(opts.concepts);
    var events = domainEvents(opts.events, source.domain_id);
    var score = progress ? progress.derived_score : null;
    var evidence = [];
    concepts.forEach(function (concept) {
      var items = conceptEvidence(concept);
      if (!items.length) {
        items = [baseEvidence('training', 'concept-' + text(concept.concept_id, ''), text(concept.title, '知识点'), text(concept.kind, 'concept'))];
      }
      evidence = evidence.concat(items);
    });
    events.forEach(function (event) {
      evidence = evidence.concat(evidenceFromRaw(event.evidence, event, 'd'));
    });
    var status = statusFromScore(score);
    return {
      id: text(source.domain_id, ''),
      label: text(source.title, text(source.slug, '未命名学习域')),
      status: status,
      progressSource: 'derived',
      progressLabel: percent(score) + ' · ' + concepts.length + ' 个知识点',
      summary: text(source.summary, concepts.length ? concepts.map(function (c) { return text(c.title, ''); }).filter(Boolean).slice(0, 3).join(' / ') : ''),
      relation: { type: 'derived', label: '域派生进度' },
      evidence: evidence.slice(0, 12)
    };
  }

  function adaptDomains(input) {
    var opts = input || {};
    var allConcepts = array(opts.concepts);
    var progressById = {};
    array(opts.progress).forEach(function (row) {
      if (row && row.domain_id) progressById[row.domain_id] = row;
    });
    return array(opts.domains)
      .map(function (domain) {
        var domainId = text(domain && domain.domain_id, '');
        var concepts = allConcepts.filter(function (concept) {
          return array(concept.domains).some(function (item) { return item && item.domain_id === domainId; });
        });
        return adaptDomain(domain, { progress: progressById[domainId], concepts: concepts, events: opts.events });
      })
      .filter(function (domain) { return !!domain.id; });
  }

  function adaptPattern(input) {
    var opts = input || {};
    var line = opts.line && typeof opts.line === 'object' ? opts.line : null;
    var domains = array(opts.domains);
    var selected = null;
    for (var i = 0; i < domains.length; i += 1) {
      if (domains[i].id === opts.selectedDomainId) selected = domains[i];
    }
    if (!selected && domains.length) selected = domains[0];
    var title = opts.title || (selected ? selected.label : '学习项目');
    var description = opts.description || (selected && selected.summary ? selected.summary : '');
    var meta = '';
    if (line && line.line_id) {
      meta = '学习线 ' + line.line_id + ' · ' + text(line.status, 'active');
      if (line.last_active_at) meta += ' · 最近 ' + text(line.last_active_at, '');
      if (!title) title = '学习线 ' + line.line_id;
    }
    return {
      id: line && line.line_id ? line.line_id : (selected ? 'domain:' + selected.id : 'learning'),
      title: title,
      description: description,
      meta: meta
    };
  }

  /** 联合训练逐域结果 → Graph 的 training DTO。失败与部分失败都保留原始 message。 */
  function adaptTraining(title, results) {
    var rows = array(results);
    var changes = rows.map(function (row, index) {
      var item = row && typeof row === 'object' ? row : {};
      return {
        id: text(item.id, 'change-' + (index + 1)),
        domainId: text(item.domainId, ''),
        label: text(item.label, text(item.domainId, '未知学习域')),
        // from/to 由调用方给可读文本（如「25%」「学习中」）；这里不再二次归一化，
        // 否则真实 API 的百分比会被当成未知状态。
        from: text(item.from, '—'),
        to: text(item.to, '—'),
        status: changeStatus(item.status),
        message: text(item.message, ''),
        eventId: text(item.eventId, ''),
        evidence: array(item.evidence)
      };
    });
    var applied = changes.filter(function (change) { return change.status === 'applied'; }).length;
    var failed = changes.filter(function (change) { return change.status === 'failed'; }).length;
    var overall = failed === 0 ? (changes.length ? 'complete' : 'failed') : applied === 0 ? 'failed' : 'partial';
    var summary;
    if (overall === 'complete') summary = '联合训练已完成：' + applied + ' 个学习域各写入 1 条原子训练事件。';
    else if (overall === 'partial') summary = '联合训练部分完成：' + applied + ' 个学习域已写入，' + failed + ' 个失败；失败域没有改进度。';
    else summary = '联合训练未应用：所有学习域都失败了，进度没有变化。';
    return {
      title: text(title, '联合训练结果'),
      status: overall,
      summary: summary,
      changes: changes
    };
  }

  /**
   * 公开组件。domain/evidence 回调接收保留原字段的规范化 DTO；组件自身不发请求。
   */
  function Graph(props) {
    props = props || {};
    var expandedState = useState(!!props.defaultExpanded);
    var expanded = expandedState[0];
    var setExpanded = expandedState[1];
    var selectedState = useState(null);
    var selectedId = selectedState[0];
    var setSelectedId = selectedState[1];
    var domainRefs = useRef([]);

    if (!props.data || !props.data.pattern || !array(props.data.domains).length) {
      return renderEmpty(props, props.data && props.data.pattern ? normalizePattern(props.data.pattern) : null);
    }

    var pattern = normalizePattern(props.data.pattern);
    var domains = normalizeDomains(props.data.domains);
    var training = normalizeTraining(props.data.training, domains);
    var requestedMax = parseInt(props.maxVisibleDomains, 10);
    var maxVisible = isFinite(requestedMax) && requestedMax > 0 ? Math.max(3, requestedMax) : 6;
    var visible = expanded ? domains : domains.slice(0, maxVisible);
    var selected = visible.find(function (domain) { return domain.id === selectedId; }) || visible[0];
    var positions = visible.map(function (_, index) { return positionAt(index, visible.length); });
    domainRefs.current = domainRefs.current.slice(0, visible.length);

    function selectDomain(domain, index) {
      setSelectedId(domain.id);
      if (typeof props.onSelectDomain === 'function') {
        props.onSelectDomain(domain, { pattern: pattern, index: index });
      }
    }

    function onDomainKeyDown(event, index) {
      var next = -1;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % visible.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + visible.length) % visible.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = visible.length - 1;
      if (next < 0) return;
      event.preventDefault();
      var target = domainRefs.current[next];
      if (target && typeof target.focus === 'function') target.focus();
    }

    var title = props.title || T('learning.title', '学习脉络');
    var subtitle = props.subtitle || pattern.description || T('learning.subtitle', '以 practical pattern 连接学习域，区分直接训练与派生进度。');
    var stageClass = 'kb-learning-stage' + (expanded ? ' kb-learning-stage-expanded' : '');
    var rootClass = 'kb-learning ' + text(props.className, '');

    return h(
      'section',
      { className: rootClass, 'aria-label': title },
      h(
        'header',
        { className: 'kb-learning-header' },
        h('div', { className: 'kb-learning-heading' },
          h('h2', null, title),
          h('p', null, subtitle)
        ),
        domains.length > maxVisible ? h(
          'button',
          {
            type: 'button',
            className: 'kb-btn kb-btn-sm kb-learning-expand',
            'aria-expanded': expanded,
            onClick: function () { setExpanded(!expanded); }
          },
          expanded
            ? T('learning.collapse', '折叠学习域') + ' · ' + maxVisible + '/' + domains.length
            : T('learning.expand', '展开全部学习域') + ' · ' + domains.length
        ) : null
      ),
      renderLegend(),
      domains.length > maxVisible && !expanded ? h(
        'p',
        { className: 'kb-learning-fold-note', role: 'status' },
        T('learning.fold_note', '大数据量已折叠，仅显示部分学习域。') + ' ' + visible.length + '/' + domains.length
      ) : null,
      h(
        'div',
        {
          className: stageClass,
          role: 'group',
          'aria-label': T('learning.graph.group', '学习脉络图：Tab 选择节点，方向键在学习域之间移动')
        },
        renderPattern(pattern, props.onSelectPattern),
        !expanded ? h(
          'svg',
          { className: 'kb-learning-edges', viewBox: '0 0 1000 620', 'aria-hidden': 'true', focusable: 'false' },
          visible.map(function (domain, index) {
            var point = positions[index];
            var derived = domain.progressSource === 'derived' || domain.relation.type === 'derived';
            return h('line', {
              key: domain.id,
              x1: 500,
              y1: 310,
              x2: point.x,
              y2: point.y,
              className: 'kb-learning-edge ' + (derived ? 'kb-learning-edge-derived' : 'kb-learning-edge-direct') + (selected.id === domain.id ? ' kb-learning-edge-selected' : ''),
              'data-relation-type': domain.relation.type,
              vectorEffect: 'non-scaling-stroke'
            });
          })
        ) : null,
        !expanded ? visible.map(function (domain, index) {
          var point = positions[index];
          return h(
            'span',
            {
              key: 'label-' + domain.id,
              className: 'kb-learning-edge-label',
              style: { left: (500 + (point.x - 500) * 0.58) / 10 + '%', top: (310 + (point.y - 310) * 0.58) / 6.2 + '%' }
            },
            domain.relation.label
          );
        }) : null,
        visible.map(function (domain, index) {
          return h(
            'button',
            {
              key: domain.id,
              type: 'button',
              ref: function (node) { domainRefs.current[index] = node; },
              className: 'kb-learning-node kb-learning-status-' + domain.status + (selected.id === domain.id ? ' kb-learning-node-selected' : ''),
              style: nodeStyle(positions[index], expanded),
              'data-domain-id': domain.id,
              'data-progress-source': domain.progressSource,
              'aria-pressed': selected.id === domain.id,
              'aria-label': domain.label + '，' + statusText(domain.status) + '，' + progressText(domain) + '，' + domain.relation.label,
              onClick: function () { selectDomain(domain, index); },
              onKeyDown: function (event) { onDomainKeyDown(event, index); }
            },
            h('span', { className: 'kb-learning-node-top' },
              h('strong', null, domain.label),
              h(StatusBadge, { status: domain.status })
            ),
            h('span', { className: 'kb-learning-node-relation' }, domain.relation.label),
            h('span', { className: 'kb-learning-node-progress' }, progressText(domain))
          );
        })
      ),
      renderEvidence(props, pattern, selected),
      renderTraining(training)
    );
  }

  return {
    Graph: Graph,
    // 真实 API DTO 适配：30-data.js 的 KBViews.Learning 调这些纯函数再渲染 Graph。
    adaptDomains: adaptDomains,
    adaptDomain: adaptDomain,
    adaptPattern: adaptPattern,
    adaptTraining: adaptTraining,
    adaptEvent: adaptEvent,
    statusFromScore: statusFromScore,
    percent: percent,
    relationLabel: relationLabel,
    evidenceFromRaw: evidenceFromRaw,
    STATUS: Object.assign({}, STATUS),
    TRAINING_STATUS: Object.assign({}, TRAINING_STATUS),
    CHANGE_STATUS: Object.assign({}, CHANGE_STATUS)
  };
})();
