"""笔记纯文本解析：query_terms / citations / wikilinks / fenced_blocks。

纯函数测试，不启动 daemon、不碰 SQLite。
"""

import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

from kb import note_text  # noqa: E402


class QueryTermsTest(unittest.TestCase):
    def test_chinese_query_hits_required_terms(self):
        terms = note_text.query_terms("半终止的4-3延留怎么处理")
        for expected in ("半终", "终止", "延留", "4-3"):
            self.assertIn(expected, terms)
        self.assertNotIn("怎么", terms)
        self.assertNotIn("处理", terms)
        self.assertNotIn("的", terms)
        # 去重保序：按首次出现排列，不是按集合顺序。
        self.assertLess(terms.index("半终"), terms.index("终止"))
        self.assertLess(terms.index("终止"), terms.index("4-3"))
        self.assertLess(terms.index("4-3"), terms.index("延留"))

    def test_ascii_words_lowercased(self):
        self.assertEqual(
            note_text.query_terms("Partimento 4-3 cadence_test 12"),
            ["partimento", "4-3", "cadence_test", "12"],
        )

    def test_cjk_run_kept_whole_then_bigrams(self):
        self.assertEqual(note_text.query_terms("延留"), ["延留"])
        self.assertEqual(note_text.query_terms("半终止"), ["半终止", "半终", "终止"])

    def test_long_cjk_run_kept_as_bigrams_only(self):
        query = "延留音半终止和弦处理方式"  # 12 字，超过上限
        terms = note_text.query_terms(query)
        self.assertNotIn(query, terms)
        for expected in ("延留", "留音", "半终", "终止", "和弦", "方式"):
            self.assertIn(expected, terms)
        # 由两个停用字组成的 bigram 仍被过滤。
        self.assertNotIn("处理", terms)

    def test_cjk_term_length_boundary(self):
        eight = "音乐理论分析笔记"  # 8 字：整串保留
        nine = "音乐理论分析笔记库"  # 9 字：只留 bigram
        self.assertEqual(len(eight), 8)
        self.assertEqual(len(nine), 9)
        self.assertIn(eight, note_text.query_terms(eight))
        self.assertNotIn(nine, note_text.query_terms(nine))
        self.assertIn("理论", note_text.query_terms(nine))  # 超长串仍生成 bigram

    def test_single_cjk_char(self):
        self.assertEqual(note_text.query_terms("听"), ["听"])
        self.assertEqual(note_text.query_terms("的"), [])
        self.assertEqual(note_text.query_terms("我"), [])

    def test_pure_stopword_queries(self):
        for query in ("怎么", "问题", "处理问题", "笔记资料", "什么", "为什么"):
            self.assertEqual(note_text.query_terms(query), [], query)

    def test_bigram_with_one_content_char_is_kept(self):
        # 「止的」含实词「止」，按规则不因「的」而整条丢掉。
        terms = note_text.query_terms("半终止的")
        self.assertIn("止的", terms)
        self.assertEqual(note_text.query_terms("终止"), ["终止"])

    def test_dedupe_keeps_first_order(self):
        self.assertEqual(note_text.query_terms("延留 延留 终止"), ["延留", "终止"])
        self.assertEqual(note_text.query_terms("Bach bach BACH"), ["bach"])

    def test_max_terms(self):
        self.assertEqual(note_text.query_terms("alpha beta gamma", 2), ["alpha", "beta"])
        self.assertEqual(note_text.query_terms("alpha beta", 0), [])
        self.assertEqual(note_text.query_terms("alpha beta", -3), [])
        self.assertEqual(note_text.query_terms("alpha beta", None), ["alpha", "beta"])
        # 截断发生在去重与过滤之后：停用词不占额度。
        self.assertEqual(note_text.query_terms("怎么 alpha", 1), ["alpha"])

    def test_empty_and_non_str(self):
        self.assertEqual(note_text.query_terms(""), [])
        self.assertEqual(note_text.query_terms(None), [])
        self.assertEqual(note_text.query_terms(123), [])
        self.assertEqual(note_text.query_terms("，。！？"), [])

    def test_hyphen_between_cjk_is_not_a_term(self):
        self.assertEqual(note_text.query_terms("延留-终止"), ["延留", "终止"])
        self.assertEqual(note_text.query_terms("_"), [])


class CitationsTest(unittest.TestCase):
    def test_page_heading_and_bare(self):
        body = "见 [[bach_precepts_1994#p49]] 与 [[C011#Cadence]]，还有 [[st_01M8EF4JN7AH7DPKSS]]"
        self.assertEqual(
            note_text.citations(body),
            ["bach_precepts_1994#p49", "C011#Cadence", "st_01M8EF4JN7AH7DPKSS"],
        )

    def test_alias_and_dedupe(self):
        body = "[[a#p12]] [[a#p12|显示文本]] [[a#P012]] [[a#p49]]"
        self.assertEqual(note_text.citations(body), ["a#p12", "a#p49"])

    def test_page_prefix_normalized(self):
        self.assertEqual(note_text.citations("[[x#P49]]"), ["x#p49"])
        self.assertEqual(note_text.citations("[[x#p07]]"), ["x#p7"])
        self.assertEqual(note_text.citations("[[x#p0]]"), ["x#p0"])

    def test_whitespace_inside_link(self):
        self.assertEqual(note_text.citations("[[ a # p12 ]]"), ["a#p12"])
        self.assertEqual(note_text.citations("[[ a |别名]]"), ["a"])

    def test_heading_with_spaces_kept(self):
        self.assertEqual(
            note_text.citations("[[x#Some Heading]] [[x#Some  Heading]]"),
            ["x#Some Heading", "x#Some  Heading"],
        )

    def test_ignores_non_links(self):
        self.assertEqual(note_text.citations("[not a citation]"), [])
        self.assertEqual(note_text.citations("[[unclosed"), [])
        self.assertEqual(note_text.citations("[[x#p1"), [])
        self.assertEqual(note_text.citations("[[]]"), [])
        self.assertEqual(note_text.citations("[[|别名]]"), [])

    def test_empty(self):
        self.assertEqual(note_text.citations(""), [])
        self.assertEqual(note_text.citations(None), [])

    def test_no_duplicate_wikilinks_confusion(self):
        self.assertEqual(note_text.citations("[[note-a]] [[note-a]]"), ["note-a"])


class WikilinksTest(unittest.TestCase):
    def test_basic_alias_and_order(self):
        body = "见 [[note-a]]、[[note-b|别名]] 与 [[note-a|第二个别名]]"
        links = note_text.wikilinks(body)
        self.assertEqual([link["slug"] for link in links], ["note-a", "note-b"])
        # 按 slug 去重，先出现的那条（含别名）优先。
        self.assertEqual(
            links[0], {"slug": "note-a", "alias": None, "raw": "[[note-a]]"}
        )
        self.assertEqual(
            links[1], {"slug": "note-b", "alias": "别名", "raw": "[[note-b|别名]]"}
        )

    def test_skips_hash_references(self):
        body = "[[note-c#p12]] [[note-d#标题]] [[note-e]]"
        self.assertEqual([link["slug"] for link in note_text.wikilinks(body)], ["note-e"])

    def test_citations_and_wikilinks_are_disjoint(self):
        body = "[[pure]] [[paged#p3]]"
        self.assertEqual(note_text.citations(body), ["pure", "paged#p3"])
        self.assertEqual([link["slug"] for link in note_text.wikilinks(body)], ["pure"])

    def test_empty_slug_skipped(self):
        self.assertEqual(note_text.wikilinks("[[]] [[|别名]] [[  ]]"), [])
        self.assertEqual(note_text.wikilinks("no links here"), [])
        self.assertEqual(note_text.wikilinks(""), [])
        self.assertEqual(note_text.wikilinks(None), [])

    def test_empty_alias_is_none(self):
        links = note_text.wikilinks("[[a|]]")
        self.assertEqual(links, [{"slug": "a", "alias": None, "raw": "[[a|]]"}])


class FencedBlocksTest(unittest.TestCase):
    BODY = (
        "前言\n"
        "```kb-claim\n"
        "a\n"
        "b\n"
        "```\n"
        "中间段落\n"
        "``` kb-claim \n"
        "c\n"
        "```\n"
    )

    def test_single_block_content_and_offsets(self):
        blocks = note_text.fenced_blocks(self.BODY)
        self.assertEqual(len(blocks), 2)
        first, second = blocks
        self.assertEqual(first["info"], "kb-claim")
        self.assertEqual(first["content"], "a\nb")
        self.assertEqual(self.BODY[first["start"] : first["end"]], "a\nb")
        # info 首尾空白被忽略，保存的是 strip 后的值。
        self.assertEqual(second["info"], "kb-claim")
        self.assertEqual(second["content"], "c")
        self.assertEqual(self.BODY[second["start"] : second["end"]], "c")
        self.assertLess(first["end"], second["start"])

    def test_other_info_is_ignored(self):
        body = "```js\nconsole.log(1)\n```\n"
        self.assertEqual(note_text.fenced_blocks(body), [])
        self.assertEqual(note_text.fenced_blocks(body, "js")[0]["content"], "console.log(1)")

    def test_info_must_match_exactly(self):
        body = "```kb-claim title=x\n内容\n```\n"
        self.assertEqual(note_text.fenced_blocks(body), [])
        self.assertEqual(len(note_text.fenced_blocks(body, "kb-claim title=x")), 1)

    def test_info_argument_is_stripped(self):
        body = "```kb-claim\n内容\n```\n"
        self.assertEqual(len(note_text.fenced_blocks(body, "  kb-claim  ")), 1)

    def test_empty_info_matches_bare_fence(self):
        body = "```\n裸内容\n```\n"
        self.assertEqual(note_text.fenced_blocks(body), [])
        blocks = note_text.fenced_blocks(body, "")
        self.assertEqual(blocks[0]["content"], "裸内容")
        self.assertEqual(blocks[0]["info"], "")

    def test_unclosed_fence_dropped(self):
        body = "```kb-claim\n没关\n"
        self.assertEqual(note_text.fenced_blocks(body), [])

    def test_closed_then_unclosed(self):
        body = "```kb-claim\n好的\n```\n```kb-claim\n坏的\n"
        blocks = note_text.fenced_blocks(body)
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0]["content"], "好的")

    def test_nested_backticks_do_not_close(self):
        body = "```kb-claim\n用 ```js 包一段\n还在块内\n```\n"
        blocks = note_text.fenced_blocks(body)
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0]["content"], "用 ```js 包一段\n还在块内")

    def test_inner_fenced_line_is_content(self):
        body = '```kb-claim\n```json\n{"a": 1}\n```\n```\n'
        blocks = note_text.fenced_blocks(body)
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0]["content"], '```json\n{"a": 1}')

    def test_longer_fence_needs_longer_close(self):
        body = "````kb-claim\nalpha ``` beta\n```\n````\n"
        blocks = note_text.fenced_blocks(body)
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0]["content"], "alpha ``` beta\n```")

    def test_empty_content(self):
        body = "```kb-claim\n```\n"
        blocks = note_text.fenced_blocks(body)
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0]["content"], "")
        self.assertEqual(blocks[0]["start"], blocks[0]["end"])
        self.assertEqual(body[blocks[0]["start"] : blocks[0]["end"]], "")

    def test_crlf_line_endings(self):
        body = "```kb-claim\r\nline\r\n```\r\n"
        blocks = note_text.fenced_blocks(body)
        self.assertEqual(len(blocks), 1)
        self.assertEqual(blocks[0]["content"], "line")
        self.assertEqual(body[blocks[0]["start"] : blocks[0]["end"]], "line")

    def test_block_at_eof_without_trailing_newline(self):
        body = "```kb-claim\nx\n```"
        blocks = note_text.fenced_blocks(body)
        self.assertEqual(blocks[0]["content"], "x")

    def test_blank_line_inside_content(self):
        body = "```kb-claim\na\n\nb\n```\n"
        self.assertEqual(note_text.fenced_blocks(body)[0]["content"], "a\n\nb")

    def test_fence_with_backtick_in_info_is_not_opening(self):
        body = "```kb`claim\nx\n```\n"
        self.assertEqual(note_text.fenced_blocks(body), [])

    def test_tilde_fence_ignored(self):
        body = "~~~kb-claim\nx\n~~~\n"
        self.assertEqual(note_text.fenced_blocks(body), [])

    def test_empty_body(self):
        self.assertEqual(note_text.fenced_blocks(""), [])
        self.assertEqual(note_text.fenced_blocks(None), [])

    def test_three_blocks_in_order(self):
        body = (
            "```kb-claim\none\n```\n"
            "```js\nskip\n```\n"
            "```kb-claim\ntwo\n```\n"
            "```kb-claim\nthree\n```\n"
        )
        blocks = note_text.fenced_blocks(body)
        self.assertEqual([block["content"] for block in blocks], ["one", "two", "three"])
        for block in blocks:
            self.assertEqual(body[block["start"] : block["end"]], block["content"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
