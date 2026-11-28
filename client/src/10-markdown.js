/* 10-markdown.js — 知识管家笔记 Markdown 渲染器（GFM 子集）
 *
 * 纯函数，无依赖，不访问 DOM / window / fetch。
 *   KBMarkdown.render(markdown)     -> 完整 HTML 字符串
 *   KBMarkdown.renderInline(text)   -> 行内 HTML 字符串（不包 <p>）
 *
 * 安全约定：文档里的原始 HTML 永远不作为标签执行，所有用户文本都先做
 * & < > " 转义；链接/图片地址只允许 http(s)、mailto 和相对路径。
 *
 * 知识管家扩展：
 *   [[C011#p49]] / [[C011#p49-51]] / [[slug#Some Heading]] / [[note_id]]
 *   〔p.49〕
 */
var KBMarkdown = (function () {
  'use strict';

  var HARD_BREAK = '\uE000';
  var PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
  var BLANK_RE = /^[ \t]*$/;
  var ASCII_ALNUM_RE = /[A-Za-z0-9]/;
  var SLUG_FILTER = null;

  /* ---------------------------------------------------------------- utils */

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isSpaceChar(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
  }

  function isAsciiAlnum(ch) {
    return !!ch && ASCII_ALNUM_RE.test(ch);
  }

  function countRun(s, index, ch) {
    var j = index;
    while (s.charAt(j) === ch) j++;
    return j - index;
  }

  function countChar(s, ch) {
    var total = 0;
    for (var i = 0; i < s.length; i++) if (s.charAt(i) === ch) total++;
    return total;
  }

  function countLeadingSpaces(line) {
    var i = 0;
    while (i < line.length && (line.charAt(i) === ' ' || line.charAt(i) === '\t')) i++;
    return i;
  }

  function unescapeMd(value) {
    var s = String(value == null ? '' : value);
    var out = '';
    var i = 0;
    while (i < s.length) {
      if (s.charAt(i) === '\\' && i + 1 < s.length && PUNCT.indexOf(s.charAt(i + 1)) >= 0) {
        out += s.charAt(i + 1);
        i += 2;
      } else {
        out += s.charAt(i);
        i++;
      }
    }
    return out;
  }

  function plainLabel(label) {
    var t = String(label == null ? '' : label)
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[\[([^\[\]]+)\]\]/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/[*_~]/g, '');
    return unescapeMd(t);
  }

  function normalizeRefId(label) {
    return unescapeMd(String(label == null ? '' : label))
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  /* ------------------------------------------------------------ slug / id */

  function slugify(text) {
    var t = String(text == null ? '' : text).toLowerCase();
    t = t
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[\[([^\[\]]+)\]\]/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/[*_~]/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (SLUG_FILTER === null) {
      try {
        SLUG_FILTER = new RegExp('[^\\p{L}\\p{N}\\s_-]', 'gu');
      } catch (err) {
        SLUG_FILTER = /[^A-Za-z0-9_\s-]/g;
      }
    }
    t = t.replace(SLUG_FILTER, '').trim().replace(/\s+/g, '-');
    return t || 'section';
  }

  function uniqueSlug(ctx, text) {
    var base = slugify(text);
    var seen = ctx.slugs;
    if (seen[base] === undefined) {
      seen[base] = 0;
      return base;
    }
    seen[base] += 1;
    return base + '-' + seen[base];
  }

  function makeHeading(level, text, ctx) {
    var id = uniqueSlug(ctx, plainLabel(text));
    return '<h' + level + ' id="' + esc(id) + '">' +
      renderInlineRaw(text, { refs: ctx.refs }, 0) +
      '</h' + level + '>';
  }

  /* -------------------------------------------------------------- URL safety */

  function safeUrl(raw) {
    var u = String(raw == null ? '' : raw).trim();
    if (u === '') return '';
    // Control characters could hide a scheme from a naive check; reject them.
    if (/[\u0000-\u001F\u007F]/.test(u)) return null;
    // Protocol-relative URLs are not allowed. Browsers treat a backslash like
    // a slash in special schemes, so "/\\evil.com" or "\\/evil.com" would
    // resolve to a foreign origin; normalise the first two characters.
    if (u.slice(0, 2).replace(/\\/g, '/') === '//') return null;
    var m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(u);
    if (m) {
      var scheme = m[1].toLowerCase();
      if (scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto') return null;
    }
    return u;
  }

  /* ------------------------------------------------------------- inline text */

  function isInlineSpecial(s, j, opts) {
    var ch = s.charAt(j);
    if (ch === '\\' || ch === '`' || ch === '*' || ch === '_' || ch === '〔' || ch === HARD_BREAK) return true;
    if (ch === '[') return true;
    if (ch === '!' && s.charAt(j + 1) === '[') return true;
    if (ch === '~' && s.charAt(j + 1) === '~') return true;
    if (ch === '<' && !opts.noLinks) return true;
    if (ch === 'h' && !opts.noLinks &&
        (s.indexOf('http://', j) === j || s.indexOf('https://', j) === j)) return true;
    return false;
  }

  /* ---------------- 前瞻扫描预算（P1-H1：未闭合标记的 O(n²)） ----------------
   * 未闭合的 `~~` / `[` / `[a](` 以前会一路扫到串尾：一个 20k 长的
   * 「~~a~~a…」串里每个候选都把剩下的全部字符扫一遍，整体退化成 O(n²)
   * （实测 20k 输入 3.5s / 2.3s）。现在每个候选最多向前看 SCAN_WINDOW
   * 个字符，一次 renderInlineRaw 的前瞻总量另有 SCAN_BUDGET；预算用尽
   * 后剩下的候选直接按字面文本处理（bail）。正常文档里构造长度远小于
   * 窗口，渲染结果一个字符都不变。
   */
  var SCAN_WINDOW = 4096;
  var SCAN_BUDGET = 200000;

  function newScan() {
    return { left: SCAN_BUDGET };
  }

  /** 还能继续往后看吗？同时按窗口与总预算记账，超了让调用方 bail。 */
  function scanCan(scan, origin, at) {
    if (!scan) return true;
    if (at - origin >= SCAN_WINDOW) return false;
    if (scan.left <= 0) return false;
    scan.left -= 1;
    return true;
  }

  function findCodeClose(s, from, runLength, scan, origin) {
    var i = from;
    var start = origin === undefined ? from : origin;
    while (i < s.length) {
      if (!scanCan(scan, start, i)) return -1;
      if (s.charAt(i) === '`') {
        var run = countRun(s, i, '`');
        if (run === runLength) return i;
        i += run;
      } else {
        i++;
      }
    }
    return -1;
  }

  function renderInlineRaw(text, opts, depth) {
    var s = String(text == null ? '' : text);
    opts = opts || {};
    if (depth > 16) return esc(s);

    // 每次顶层 renderInlineRaw 一份前瞻预算；嵌套调用（标签文字）各自重新记账，
    // 而嵌套只会在外层构造解析成功后才发生，所以总量仍然有界。
    var scan = newScan();
    var out = [];
    var i = 0;
    var n = s.length;

    while (i < n) {
      var c = s.charAt(i);

      if (c === HARD_BREAK) {
        out.push('<br>');
        i++;
        continue;
      }

      if (c === '\\') {
        var escapedCh = s.charAt(i + 1);
        if (escapedCh && PUNCT.indexOf(escapedCh) >= 0) {
          out.push(esc(escapedCh));
          i += 2;
          continue;
        }
        out.push('\\');
        i++;
        continue;
      }

      if (c === '`') {
        var runLength = countRun(s, i, '`');
        var codeClose = findCodeClose(s, i + runLength, runLength, scan, i);
        if (codeClose >= 0) {
          var code = s.slice(i + runLength, codeClose)
            .split(HARD_BREAK).join(' ')
            .replace(/\n/g, ' ');
          if (code.length > 2 && code.charAt(0) === ' ' &&
              code.charAt(code.length - 1) === ' ' && /[^ ]/.test(code)) {
            code = code.slice(1, -1);
          }
          out.push('<code>' + esc(code) + '</code>');
          i = codeClose + runLength;
          continue;
        }
        out.push(esc(s.slice(i, i + runLength)));
        i += runLength;
        continue;
      }

      if (c === '!' && s.charAt(i + 1) === '[') {
        var image = parseLinkOrImage(s, i, true, opts, depth, scan);
        if (image) {
          out.push(image.html);
          i = image.next;
          continue;
        }
        var refImage = parseReferenceLinkOrImage(s, i, true, opts, depth, scan);
        if (refImage) {
          out.push(refImage.html);
          i = refImage.next;
          continue;
        }
      }

      if (c === '[') {
        if (s.charAt(i + 1) === '[' && !opts.noLinks) {
          var citation = parseCitation(s, i, scan);
          if (citation) {
            out.push(citation.html);
            i = citation.next;
            continue;
          }
        }
        if (!opts.noLinks) {
          var link = parseLinkOrImage(s, i, false, opts, depth, scan);
          if (link) {
            out.push(link.html);
            i = link.next;
            continue;
          }
          var refLink = parseReferenceLinkOrImage(s, i, false, opts, depth, scan);
          if (refLink) {
            out.push(refLink.html);
            i = refLink.next;
            continue;
          }
        }
      }

      if (c === '<' && !opts.noLinks) {
        var autolink = parseAutolink(s, i);
        if (autolink) {
          out.push(autolink.html);
          i = autolink.next;
          continue;
        }
      }

      if (!opts.noLinks && c === 'h' &&
          (s.indexOf('http://', i) === i || s.indexOf('https://', i) === i)) {
        var bare = parseBareUrl(s, i);
        if (bare) {
          out.push(bare.html);
          i = bare.next;
          continue;
        }
      }

      if (c === '~' && s.charAt(i + 1) === '~') {
        var strike = parseStrike(s, i, opts, depth, scan);
        if (strike) {
          out.push(strike.html);
          i = strike.next;
          continue;
        }
      }

      if (c === '*' || c === '_') {
        var emphasis = parseEmphasis(s, i, opts, depth, scan);
        if (emphasis) {
          out.push(emphasis.html);
          i = emphasis.next;
          continue;
        }
      }

      if (c === '〔') {
        var pagemark = parsePagemark(s, i);
        if (pagemark) {
          out.push(pagemark.html);
          i = pagemark.next;
          continue;
        }
      }

      // Plain text run (starts with the current char, so always makes progress).
      var j = i + 1;
      while (j < n && !isInlineSpecial(s, j, opts)) j++;
      out.push(esc(s.slice(i, j)));
      i = j;
    }

    return out.join('');
  }

  function parsePagemark(s, i) {
    // 只在近处找一个字：不让一串 `〔` 把 indexOf 变成 O(n²)。
    var close = -1;
    var hi = Math.min(s.length, i + 41);
    for (var k = i + 1; k < hi; k++) {
      if (s.charAt(k) === '〕') {
        close = k;
        break;
      }
    }
    if (close < 0) return null;
    var inner = s.slice(i + 1, close);
    var m = /^p\.(\d+)(?:[ \t]*[-–][ \t]*(\d+))?$/.exec(inner);
    if (!m) return null;
    var page = m[2] ? m[1] + '-' + m[2] : m[1];
    var label = m[2] ? 'pp.' + m[1] + '–' + m[2] : 'p.' + m[1];
    return {
      html: '<span class="kb-pagemark" data-page="' + esc(page) + '">' + esc(label) + '</span>',
      next: close + 1
    };
  }

  function citationLabel(target) {
    var hash = target.indexOf('#');
    if (hash <= 0) return target;
    var base = target.slice(0, hash).trim();
    var frag = target.slice(hash + 1).trim();
    var pm = /^p(\d+)(?:-(\d+))?$/i.exec(frag);
    if (pm) {
      if (pm[2]) return base + ' · pp.' + pm[1] + '–' + pm[2];
      return base + ' · p.' + pm[1];
    }
    return base + ' · ' + frag;
  }

  function parseCitation(s, i, scan) {
    var end = -1;
    for (var j = i + 2; j < s.length; j++) {
      if (!scanCan(scan, i, j)) return null;
      var ch = s.charAt(j);
      if (ch === '\n' || ch === '[') return null;
      if (ch === ']') {
        if (s.charAt(j + 1) === ']') {
          end = j;
          break;
        }
        return null;
      }
    }
    if (end <= i + 2) return null;
    var target = s.slice(i + 2, end).trim();
    if (!target) return null;
    return {
      html: '<a class="kb-cite" data-cite="' + esc(target) + '" href="#">' +
        esc(citationLabel(target)) + '</a>',
      next: end + 2
    };
  }

  function parseAutolink(s, i) {
    var end = s.indexOf('>', i + 1);
    if (end < 0 || end - i > 2048) return null;
    var inner = s.slice(i + 1, end);
    if (!inner || /[\s<>]/.test(inner)) return null;

    if (/^[A-Za-z][A-Za-z0-9+.-]{1,31}:/.test(inner)) {
      var safe = safeUrl(inner);
      if (safe === null) {
        return { html: esc(s.slice(i, end + 1)), next: end + 1 };
      }
      return {
        html: '<a href="' + esc(safe) + '">' + esc(inner) + '</a>',
        next: end + 1
      };
    }

    if (/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(inner)) {
      return {
        html: '<a href="mailto:' + esc(inner) + '">' + esc(inner) + '</a>',
        next: end + 1
      };
    }

    return null;
  }

  function parseBareUrl(s, i) {
    var j = i;
    while (j < s.length) {
      var ch = s.charAt(j);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
          ch === '<' || ch === '>' || ch === '`') break;
      j++;
    }
    var raw = s.slice(i, j);
    var url = raw;
    for (;;) {
      var last = url.charAt(url.length - 1);
      if (last === '.' || last === ',' || last === ';' || last === ':' ||
          last === '!' || last === '?' || last === '\'' || last === '"') {
        url = url.slice(0, -1);
        continue;
      }
      if (last === ')' && countChar(url, '(') < countChar(url, ')')) {
        url = url.slice(0, -1);
        continue;
      }
      if (last === ']' && countChar(url, '[') < countChar(url, ']')) {
        url = url.slice(0, -1);
        continue;
      }
      break;
    }
    if (!/^https?:\/\//i.test(url)) return null;
    var safe = safeUrl(url);
    if (safe === null) return null;
    return {
      html: '<a href="' + esc(safe) + '">' + esc(url) + '</a>',
      next: i + url.length
    };
  }

  function findEmphasisClose(s, from, ch, need, scan, origin) {
    var i = from;
    var n = s.length;
    var start = origin === undefined ? from : origin;
    while (i < n) {
      if (!scanCan(scan, start, i)) return -1;
      var c = s.charAt(i);
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        var run = countRun(s, i, '`');
        var close = findCodeClose(s, i + run, run, scan, start);
        i = close >= 0 ? close + run : i + run;
        continue;
      }
      if (c !== ch) {
        i++;
        continue;
      }
      var markerRun = countRun(s, i, ch);
      var start = i + markerRun - need;
      var prev = i > 0 ? s.charAt(i - 1) : '';
      var next = s.charAt(i + markerRun);
      if (markerRun >= need && start >= from && prev !== '' && !isSpaceChar(prev)) {
        if (!(ch === '_' && next && isAsciiAlnum(next))) return start;
      }
      i += markerRun;
    }
    return -1;
  }

  function parseEmphasis(s, i, opts, depth, scan) {
    var ch = s.charAt(i);
    var run = countRun(s, i, ch);
    var after = s.charAt(i + run);
    var before = i > 0 ? s.charAt(i - 1) : '';
    if (!after || isSpaceChar(after)) return null;
    if (ch === '_' && isAsciiAlnum(before)) return null;

    if (run >= 2) {
      var strongClose = findEmphasisClose(s, i + 2, ch, 2, scan, i);
      if (strongClose >= 0) {
        var strongText = s.slice(i + 2, strongClose);
        if (strongText && !/^[ \t]|[ \t]$/.test(strongText)) {
          return {
            html: '<strong>' + renderInlineRaw(strongText, opts, depth + 1) + '</strong>',
            next: strongClose + 2
          };
        }
      }
    }

    var emClose = findEmphasisClose(s, i + 1, ch, 1, scan, i);
    if (emClose >= 0) {
      var emText = s.slice(i + 1, emClose);
      if (emText && !/^[ \t]|[ \t]$/.test(emText)) {
        return {
          html: '<em>' + renderInlineRaw(emText, opts, depth + 1) + '</em>',
          next: emClose + 1
        };
      }
    }

    return null;
  }

  function parseStrike(s, i, opts, depth, scan) {
    if (s.charAt(i) !== '~' || s.charAt(i + 1) !== '~') return null;
    var after = s.charAt(i + 2);
    if (!after || isSpaceChar(after)) return null;

    var i2 = i + 2;
    var n = s.length;
    while (i2 < n) {
      if (!scanCan(scan, i, i2)) return null;
      var c = s.charAt(i2);
      if (c === '\\') {
        i2 += 2;
        continue;
      }
      if (c === '`') {
        var run = countRun(s, i2, '`');
        var codeClose = findCodeClose(s, i2 + run, run, scan, i);
        i2 = codeClose >= 0 ? codeClose + run : i2 + run;
        continue;
      }
      if (c === '~' && s.charAt(i2 + 1) === '~') {
        var prev = s.charAt(i2 - 1);
        if (prev && !isSpaceChar(prev)) {
          var text = s.slice(i + 2, i2);
          if (text) {
            return {
              html: '<del>' + renderInlineRaw(text, opts, depth + 1) + '</del>',
              next: i2 + 2
            };
          }
        }
        var tildeRun = countRun(s, i2, '~');
        i2 += tildeRun;
        continue;
      }
      i2++;
    }
    return null;
  }

  function findLabelEnd(s, from, scan, origin) {
    var depth = 0;
    var i = from;
    var start = origin === undefined ? from : origin;
    while (i < s.length) {
      if (!scanCan(scan, start, i)) return -1;
      var c = s.charAt(i);
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        var run = countRun(s, i, '`');
        var close = findCodeClose(s, i + run, run, scan, start);
        i = close >= 0 ? close + run : i + run;
        continue;
      }
      if (c === '[') {
        depth++;
        i++;
        continue;
      }
      if (c === ']') {
        if (depth === 0) return i;
        depth--;
        i++;
        continue;
      }
      i++;
    }
    return -1;
  }

  function findParenEnd(s, open, scan, origin) {
    var depth = 0;
    var quote = '';
    var i = open;
    var start = origin === undefined ? open : origin;
    while (i < s.length) {
      if (!scanCan(scan, start, i)) return -1;
      var c = s.charAt(i);
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (quote) {
        if (c === quote) quote = '';
        i++;
        continue;
      }
      if (c === '"' || c === '\'') {
        quote = c;
        i++;
        continue;
      }
      if (c === '(') {
        depth++;
        i++;
        continue;
      }
      if (c === ')') {
        depth--;
        if (depth === 0) return i;
        i++;
        continue;
      }
      i++;
    }
    return -1;
  }

  function parseTarget(inner) {
    var s = String(inner == null ? '' : inner).trim();
    var url = '';
    var rest = '';

    if (!s) return { url: '', title: '' };

    if (s.charAt(0) === '<') {
      var gt = s.indexOf('>', 1);
      if (gt < 0) return null;
      url = s.slice(1, gt);
      rest = s.slice(gt + 1).trim();
    } else {
      var i = 0;
      var depth = 0;
      var out = '';
      while (i < s.length) {
        var c = s.charAt(i);
        if (c === '\\' && i + 1 < s.length) {
          out += c + s.charAt(i + 1);
          i += 2;
          continue;
        }
        if (c === '(') {
          depth++;
          out += c;
          i++;
          continue;
        }
        if (c === ')') {
          if (depth === 0) break;
          depth--;
          out += c;
          i++;
          continue;
        }
        if (depth === 0 && isSpaceChar(c)) break;
        out += c;
        i++;
      }
      url = out;
      rest = s.slice(i).trim();
    }

    var title = '';
    if (rest) {
      var first = rest.charAt(0);
      var last = rest.charAt(rest.length - 1);
      if ((first === '"' || first === '\'') && last === first) {
        title = rest.slice(1, -1);
      } else if (first === '(' && last === ')') {
        title = rest.slice(1, -1);
      } else {
        return null;
      }
    }

    return {
      url: unescapeMd(url),
      title: unescapeMd(title).replace(/\s+/g, ' ').trim()
    };
  }

  // Reference-style links: [text][id], [text][], [text] and their image forms.
  // Definitions are collected once per document (see collectReferences).
  function parseReferenceLinkOrImage(s, i, isImage, opts, depth, scan) {
    var refs = opts && opts.refs;
    if (!refs) return null;
    if (!isImage && opts.noLinks) return null;

    var labelStart = isImage ? i + 2 : i + 1;
    var labelEnd = findLabelEnd(s, labelStart, scan, i);
    if (labelEnd < 0) return null;

    var label = s.slice(labelStart, labelEnd);
    var next = labelEnd + 1;
    var end = next;
    var refLabel = null;

    if (s.charAt(next) === '[') {
      var refEnd = findLabelEnd(s, next + 1, scan, i);
      if (refEnd < 0) return null;
      var explicit = s.slice(next + 1, refEnd);
      refLabel = explicit.trim() ? explicit : label;
      end = refEnd + 1;
    } else {
      // Shortcut form: [id] / ![id]. It only becomes a link if the id exists.
      refLabel = label;
    }

    var key = normalizeRefId(refLabel);
    if (!key || !Object.prototype.hasOwnProperty.call(refs, key)) return null;
    var ref = refs[key];
    var safe = safeUrl(ref.url);
    if (safe === null) return null;

    // The label itself must not contain a nested link.
    var title = ref.title ? ' title="' + esc(ref.title) + '"' : '';
    if (isImage) {
      var alt = plainLabel(label).replace(/\s+/g, ' ').trim();
      return {
        html: '<img src="' + esc(safe) + '" alt="' + esc(alt) + '"' + title + '>',
        next: end
      };
    }

    var labelHtml = renderInlineRaw(label,
      { noLinks: true, refs: refs }, depth + 1);
    return {
      html: '<a href="' + esc(safe) + '"' + title + '>' + labelHtml + '</a>',
      next: end
    };
  }

  function parseLinkOrImage(s, i, isImage, opts, depth, scan) {
    var labelStart = isImage ? i + 2 : i + 1;
    var labelEnd = findLabelEnd(s, labelStart, scan, i);
    if (labelEnd < 0) return null;
    if (s.charAt(labelEnd + 1) !== '(') return null;
    var open = labelEnd + 1;
    var close = findParenEnd(s, open, scan, i);
    if (close < 0) return null;

    var raw = s.slice(i, close + 1);
    var target = parseTarget(s.slice(open + 1, close));
    if (!target) return null;

    var safe = safeUrl(target.url);
    if (safe === null) {
      return { html: esc(raw), next: close + 1 };
    }

    var label = s.slice(labelStart, labelEnd);
    var title = target.title ? ' title="' + esc(target.title) + '"' : '';

    if (isImage) {
      var alt = plainLabel(label).replace(/\s+/g, ' ').trim();
      return {
        html: '<img src="' + esc(safe) + '" alt="' + esc(alt) + '"' + title + '>',
        next: close + 1
      };
    }

    var labelHtml = renderInlineRaw(label,
      { noLinks: true, refs: opts.refs }, depth + 1);
    return {
      html: '<a href="' + esc(safe) + '"' + title + '>' + labelHtml + '</a>',
      next: close + 1
    };
  }

  /* ------------------------------------------------------------ block helpers */

  function isThematicBreak(line) {
    var m = /^ {0,3}(.*)$/.exec(line);
    if (!m) return false;
    var t = m[1].trim();
    if (t.length < 3) return false;
    if (/^(\*[ \t]*){3,}$/.test(t)) return true;
    if (/^(-[ \t]*){3,}$/.test(t)) return true;
    if (/^(_[ \t]*){3,}$/.test(t)) return true;
    return false;
  }

  function matchListMarker(line) {
    var m = /^( {0,3})([-+*]|(\d{1,9})([.)]))([ \t]+|$)(.*)$/.exec(line);
    if (!m) return null;
    var spaces = m[5];
    var rest = m[6];
    var pad;
    if (spaces.length >= 1 && spaces.length <= 4) {
      pad = spaces.length;
    } else {
      pad = 1;
      if (spaces.length > 4) rest = spaces.slice(1) + rest;
    }
    var bullet = m[3] === undefined;
    return {
      indent: m[1].length,
      marker: m[2],
      ordered: !bullet,
      bullet: bullet ? m[2] : '',
      delim: bullet ? '' : m[4],
      start: bullet ? 1 : parseInt(m[3], 10),
      content: rest,
      contentIndent: m[1].length + m[2].length + pad
    };
  }

  function isBlockStartLine(line) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) return true;
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) return true;
    if (/^ {0,3}>/.test(line)) return true;
    if (isThematicBreak(line)) return true;
    var m = matchListMarker(line);
    if (m) return !m.ordered || m.start === 1;
    return false;
  }

  // Lazy continuation only makes sense after a paragraph-ish line: a heading,
  // fence, thematic break, nested quote or code line ends the quoted block.
  function canLazyQuoteContinuation(last) {
    if (BLANK_RE.test(last)) return false;
    if (/^ {0,3}(`{3,}|~{3,})/.test(last)) return false;
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(last)) return false;
    if (/^ {0,3}>/.test(last)) return false;
    if (/^ {0,3}=+[ \t]*$/.test(last)) return false;
    if (/^ {4}/.test(last)) return false;
    return !isThematicBreak(last);
  }

  /* --------------------------------------------------------------- tables */

  function splitTableRow(line) {
    var s = String(line == null ? '' : line).trim();
    if (!s) return [];
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.length > 0 && s.charAt(s.length - 1) === '|') {
      var backslashes = 0;
      var k = s.length - 2;
      while (k >= 0 && s.charAt(k) === '\\') {
        backslashes++;
        k--;
      }
      if (backslashes % 2 === 0) s = s.slice(0, -1);
    }

    var cells = [];
    var buf = '';
    var i = 0;
    while (i < s.length) {
      var c = s.charAt(i);
      if (c === '\\' && i + 1 < s.length) {
        buf += c + s.charAt(i + 1);
        i += 2;
        continue;
      }
      if (c === '`') {
        var run = countRun(s, i, '`');
        var codeClose = findCodeClose(s, i + run, run);
        if (codeClose >= 0) {
          buf += s.slice(i, codeClose + run);
          i = codeClose + run;
          continue;
        }
        buf += s.slice(i, i + run);
        i += run;
        continue;
      }
      if (c === '|') {
        cells.push(buf.trim());
        buf = '';
        i++;
        continue;
      }
      buf += c;
      i++;
    }
    cells.push(buf.trim());
    return cells;
  }

  function parseTableDelims(line) {
    if (String(line).indexOf('|') < 0) return null;
    if (!/^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/.test(line)) return null;
    var cells = splitTableRow(line);
    if (!cells.length) return null;
    var aligns = [];
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      if (!/^:?-+:?$/.test(cell)) return null;
      var left = cell.charAt(0) === ':';
      var right = cell.charAt(cell.length - 1) === ':';
      aligns.push(left && right ? 'center' : left ? 'left' : right ? 'right' : '');
    }
    return aligns;
  }

  function isTableHeaderAt(lines, i) {
    if (i + 1 >= lines.length) return false;
    if (String(lines[i]).indexOf('|') < 0) return false;
    var aligns = parseTableDelims(lines[i + 1]);
    if (!aligns) return false;
    var header = splitTableRow(lines[i]);
    return header.length > 0 && header.length === aligns.length;
  }

  function alignAttr(align) {
    return align ? ' style="text-align:' + align + '"' : '';
  }

  function renderTable(lines, i, ctx) {
    var header = splitTableRow(lines[i]);
    var aligns = parseTableDelims(lines[i + 1]);
    if (!aligns || header.length === 0 || header.length !== aligns.length) return null;

    var rows = [];
    var j = i + 2;
    while (j < lines.length) {
      var line = lines[j];
      if (BLANK_RE.test(line)) break;
      if (isBlockStartLine(line)) break;
      rows.push(splitTableRow(line));
      j++;
    }

    var headerHtml = '<tr>';
    for (var h = 0; h < header.length; h++) {
      headerHtml += '<th' + alignAttr(aligns[h]) + '>' +
        renderInlineRaw(header[h], { refs: ctx.refs }, 0) + '</th>';
    }
    headerHtml += '</tr>';

    var bodyRows = [];
    for (var r = 0; r < rows.length; r++) {
      var cells = rows[r].slice(0, header.length);
      while (cells.length < header.length) cells.push('');
      var rowHtml = '<tr>';
      for (var c = 0; c < cells.length; c++) {
        rowHtml += '<td' + alignAttr(aligns[c]) + '>' +
          renderInlineRaw(cells[c], { refs: ctx.refs }, 0) + '</td>';
      }
      rowHtml += '</tr>';
      bodyRows.push(rowHtml);
    }

    var html = '<table>\n<thead>\n' + headerHtml + '\n</thead>';
    if (bodyRows.length) {
      html += '\n<tbody>\n' + bodyRows.join('\n') + '\n</tbody>';
    }
    html += '\n</table>';
    return { html: html, next: j };
  }

  /* ---------------------------------------------------------------- lists */

  function renderList(lines, start, ctx, depth) {
    var first = matchListMarker(lines[start]);
    var ordered = first.ordered;
    var bulletChar = first.bullet;
    var delim = first.delim;
    var listIndent = first.indent;
    var startNumber = first.start;
    var items = [];
    var loose = false;
    var i = start;

    while (i < lines.length) {
      var marker = matchListMarker(lines[i]);
      if (!marker || marker.indent !== listIndent || marker.ordered !== ordered) break;
      if (ordered ? marker.delim !== delim : marker.bullet !== bulletChar) break;

      var itemLines = [marker.content];
      var contentIndent = marker.contentIndent;
      i++;
      var blankRun = 0;
      var blankInside = false;

      while (i < lines.length) {
        var line = lines[i];
        if (BLANK_RE.test(line)) {
          itemLines.push('');
          blankRun++;
          i++;
          continue;
        }

        var nextMarker = matchListMarker(line);
        if (nextMarker && nextMarker.indent === listIndent) break;

        var lead = countLeadingSpaces(line);
        if (lead > listIndent && lead >= 2) {
          if (blankRun > 0) blankInside = true;
          itemLines.push(line.slice(Math.min(lead, contentIndent)));
          blankRun = 0;
          i++;
          continue;
        }

        if (blankRun === 0 && !isBlockStartLine(line)) {
          itemLines.push(line.replace(/^[ \t]+/, ''));
          i++;
          continue;
        }
        break;
      }

      var following = i < lines.length ? matchListMarker(lines[i]) : null;
      var continues = !!following &&
        following.indent === listIndent &&
        following.ordered === ordered &&
        (ordered ? following.delim === delim : following.bullet === bulletChar);

      if (blankRun > 0 && continues) loose = true;
      if (blankInside) loose = true;

      while (itemLines.length && BLANK_RE.test(itemLines[itemLines.length - 1])) itemLines.pop();
      while (itemLines.length && BLANK_RE.test(itemLines[0])) itemLines.shift();

      var task = null;
      if (itemLines.length) {
        var taskMatch = /^\[([ xX])\](?:[ \t]+|$)/.exec(itemLines[0]);
        if (taskMatch) {
          task = taskMatch[1].toLowerCase() === 'x';
          itemLines[0] = itemLines[0].slice(taskMatch[0].length);
        }
      }

      items.push({ lines: itemLines, task: task });
      if (!continues) break;
    }

    var hasTask = false;
    for (var t = 0; t < items.length; t++) {
      if (items[t].task !== null) hasTask = true;
    }

    var tag = ordered ? 'ol' : 'ul';
    var open = '<' + tag +
      (hasTask ? ' class="contains-task-list"' : '') +
      (ordered && startNumber !== 1 ? ' start="' + startNumber + '"' : '') + '>';
    var html = [open];

    for (var k = 0; k < items.length; k++) {
      var item = items[k];
      var body = renderBlocks(item.lines, ctx, !loose, depth + 1);
      var liClass = '';
      if (item.task !== null) {
        liClass = ' class="task-list-item"';
        var box = '<input class="task-list-item-checkbox" type="checkbox" disabled' +
          (item.task ? ' checked' : '') + '> ';
        if (body.indexOf('<p>') === 0) {
          body = '<p>' + box + body.slice(3);
        } else {
          body = box + body;
        }
      }
      html.push('<li' + liClass + '>' + body + '</li>');
    }

    html.push('</' + tag + '>');
    return { html: html.join('\n'), next: i };
  }

  /* --------------------------------------------------------------- blocks */

  function isClosingFence(line, fenceChar, fenceLen) {
    var m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    return !!m && m[1].charAt(0) === fenceChar && m[1].length >= fenceLen;
  }

  // CommonMark strips up to the opening fence's indentation from each content
  // line, so an indented fence keeps GitHub's code alignment.
  function stripFenceIndent(line, count) {
    var n = 0;
    while (n < count && line.charAt(n) === ' ') n++;
    return line.slice(n);
  }

  // A reference definition is only recognised at the start of a line, outside
  // fenced/indented code. The line itself is removed from the rendered output.
  function parseReferenceDefinition(line) {
    var m = /^ {0,3}\[([^\[\]]+)\]:[ \t]*(.*?)[ \t]*$/.exec(line);
    if (!m) return null;
    var id = m[1];
    // Footnote definitions are intentionally left as plain text (VSCode does
    // not render them by default), never as link-reference definitions.
    if (!id || id.charAt(0) === '^') return null;
    if (!m[2]) return null;
    var target = parseTarget(m[2]);
    if (!target || target.url === '') return null;
    return { id: normalizeRefId(id), url: target.url, title: target.title };
  }

  function collectReferences(lines) {
    var refs = Object.create(null);
    var fenceChar = '';
    var fenceLen = 0;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (fenceChar) {
        if (isClosingFence(line, fenceChar, fenceLen)) fenceChar = '';
        continue;
      }
      var fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence && !(fence[1].charAt(0) === '`' && fence[2].indexOf('`') >= 0)) {
        fenceChar = fence[1].charAt(0);
        fenceLen = fence[1].length;
        continue;
      }
      if (/^ {4}/.test(line)) continue;

      var def = parseReferenceDefinition(line);
      if (!def) continue;
      lines[i] = '';
      var safe = safeUrl(def.url);
      if (safe && def.id && !Object.prototype.hasOwnProperty.call(refs, def.id)) {
        refs[def.id] = { url: safe, title: def.title };
      }
    }
    return refs;
  }

  function codeHtml(codeLines) {
    if (!codeLines.length) return '';
    return esc(codeLines.join('\n')) + '\n';
  }

  function languageClass(info) {
    if (!info) return '';
    var lang = info.split(/[ \t]+/)[0];
    if (!lang) return '';
    return ' class="language-' + esc(lang) + '"';
  }

  function joinParagraph(paragraphLines) {
    var parts = [];
    for (var k = 0; k < paragraphLines.length; k++) {
      var raw = paragraphLines[k];
      if (k === paragraphLines.length - 1) {
        parts.push(raw.replace(/[ \t]+$/, ''));
        break;
      }
      var hard = false;
      var backslashes = /\\+$/.exec(raw);
      if (backslashes && backslashes[0].length % 2 === 1) {
        raw = raw.slice(0, -1);
        hard = true;
      } else {
        var trail = /[ \t]+$/.exec(raw);
        if (trail && trail[0].replace(/[^ ]/g, '').length >= 2) hard = true;
      }
      parts.push(raw.replace(/[ \t]+$/, '') + (hard ? HARD_BREAK : ' '));
    }
    return parts.join('');
  }

  function renderBlocks(lines, ctx, tight, depth) {
    if (depth > 60) return '<p>' + esc(lines.join('\n')) + '</p>';

    var out = [];
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];
      if (BLANK_RE.test(line)) {
        i++;
        continue;
      }

      // Fenced code block (``` or ~~~), unclosed runs to end of input.
      var fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fenceMatch && !(fenceMatch[1].charAt(0) === '`' && fenceMatch[2].indexOf('`') >= 0)) {
      var fenceChar = fenceMatch[1].charAt(0);
      var fenceLen = fenceMatch[1].length;
      var info = fenceMatch[2].trim();
      var fenceIndent = fenceMatch[0].length - fenceMatch[0].replace(/^ +/, '').length;
      var codeLines = [];
      i++;
      while (i < lines.length) {
        if (isClosingFence(lines[i], fenceChar, fenceLen)) {
          i++;
          break;
        }
        codeLines.push(stripFenceIndent(lines[i], fenceIndent));
        i++;
      }
        out.push('<pre><code' + languageClass(info) + '>' +
          codeHtml(codeLines) + '</code></pre>');
        continue;
      }

      // ATX heading
      var headingMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
      if (headingMatch) {
        var level = headingMatch[1].length;
        var headingText = headingMatch[2] == null ? '' : headingMatch[2];
        headingText = headingText.replace(/[ \t]+#+[ \t]*$/, '').trim();
        out.push(makeHeading(level, headingText, ctx));
        i++;
        continue;
      }

      // Thematic break
      if (isThematicBreak(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      // Blockquote (nested; supports lazy paragraph continuation).
      if (/^ {0,3}>/.test(line)) {
        var quoteLines = [];
        while (i < lines.length) {
          var quoteMatch = /^ {0,3}>[ \t]?(.*)$/.exec(lines[i]);
          if (quoteMatch) {
            quoteLines.push(quoteMatch[1]);
            i++;
            continue;
          }
          var q = lines[i];
          if (!BLANK_RE.test(q) && quoteLines.length > 0 &&
              canLazyQuoteContinuation(quoteLines[quoteLines.length - 1]) &&
              !isBlockStartLine(q)) {
            quoteLines.push(q);
            i++;
            continue;
          }
          break;
        }
        var quoteHtml = renderBlocks(quoteLines, ctx, false, depth + 1);
        out.push(quoteHtml
          ? '<blockquote>\n' + quoteHtml + '\n</blockquote>'
          : '<blockquote></blockquote>');
        continue;
      }

      // List
      if (matchListMarker(line)) {
        var listResult = renderList(lines, i, ctx, depth);
        out.push(listResult.html);
        i = listResult.next;
        continue;
      }

      // Indented code block
      if (/^ {4}/.test(line)) {
        var indentedLines = [];
        while (i < lines.length) {
          if (/^ {4}/.test(lines[i])) {
            indentedLines.push(lines[i].slice(4));
            i++;
          } else if (BLANK_RE.test(lines[i])) {
            indentedLines.push('');
            i++;
          } else {
            break;
          }
        }
        while (indentedLines.length && BLANK_RE.test(indentedLines[indentedLines.length - 1])) {
          indentedLines.pop();
        }
        out.push('<pre><code>' + codeHtml(indentedLines) + '</code></pre>');
        continue;
      }

      // GFM table
      if (isTableHeaderAt(lines, i)) {
        var table = renderTable(lines, i, ctx);
        if (table) {
          out.push(table.html);
          i = table.next;
          continue;
        }
      }

      // Paragraph, possibly promoted to a setext heading.
      var paragraph = [];
      var setextLevel = 0;
      while (i < lines.length) {
        var pLine = lines[i];
        if (BLANK_RE.test(pLine)) break;
        if (paragraph.length > 0) {
          var setextMatch = /^ {0,3}(=+|-+)[ \t]*$/.exec(pLine);
          if (setextMatch) {
            setextLevel = setextMatch[1].charAt(0) === '=' ? 1 : 2;
            i++;
            break;
          }
          if (isBlockStartLine(pLine)) break;
          if (isTableHeaderAt(lines, i)) break;
        }
        paragraph.push(pLine);
        i++;
      }

      if (!paragraph.length) {
        i++;
        continue;
      }

      if (setextLevel) {
        out.push(makeHeading(setextLevel,
          paragraph.map(function (p) { return p.replace(/[ \t]+$/, ''); }).join(' '),
          ctx));
      } else {
        var paragraphHtml = renderInlineRaw(joinParagraph(paragraph),
          { refs: ctx.refs }, 0);
        out.push(tight ? paragraphHtml : '<p>' + paragraphHtml + '</p>');
      }
    }

    return out.join('\n');
  }

  /* ------------------------------------------------------------ public API */

  /* ------------------------------------------------- 引用链接点击兜底（P2-08）
   * 引用渲染成 `<a class="kb-cite" ... href="#">`：浏览器默认行为是跳回页首，
   * 把滚动位置和阅读状态一起打乱（各视图虽然都自己处理了点击，但总有没挂
   * 处理器的地方，例如正文预览）。这里在 document 捕获阶段兜一次底：只
   * preventDefault，不 stopPropagation，视图自己的跳转照常执行。
   */
  var citeClickGuard = false;

  function guardCiteClicks() {
    if (citeClickGuard) return;
    if (typeof document === 'undefined' || !document ||
        typeof document.addEventListener !== 'function') return;
    citeClickGuard = true;
    document.addEventListener('click', function (ev) {
      var node = ev && ev.target;
      var steps = 0;
      while (node && steps < 12) {
        if (node.classList && typeof node.classList.contains === 'function' &&
            node.classList.contains('kb-cite')) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          return;
        }
        node = node.parentNode;
        steps += 1;
      }
    }, true);
  }

  function render(markdown) {
    guardCiteClicks();
    var src = markdown == null ? '' : String(markdown);
    src = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    src = src.split(HARD_BREAK).join('').replace(/\u0000/g, '');
    if (!src.trim()) return '';
    var lines = src.split('\n');
    var refs = collectReferences(lines);
    var ctx = { slugs: Object.create(null), refs: refs };
    return renderBlocks(lines, ctx, false, 0);
  }

  function renderInline(text) {
    guardCiteClicks();
    var src = text == null ? '' : String(text);
    src = src.replace(/\r\n?/g, '\n').split(HARD_BREAK).join('');
    return renderInlineRaw(src, {}, 0);
  }

  return {
    render: render,
    renderInline: renderInline
  };
})();
