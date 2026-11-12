"""Edit Word files in place so styles, bullets and numbering survive.

Paragraph indexes are positions in `doc.paragraphs` (body text, not table
cells). They shift after an insert or delete, so apply edits from the bottom
of the document upwards or call `outline` again.
"""

from copy import deepcopy
import difflib

from docx import Document
from docx.enum.text import WD_COLOR_INDEX
from docx.oxml.ns import qn
from docx.text.paragraph import Paragraph


def _open(doc_or_path):
    return Document(doc_or_path) if isinstance(doc_or_path, str) else doc_or_path


def _list_level(paragraph):
    p_pr = paragraph._p.pPr
    num_pr = p_pr.numPr if p_pr is not None else None
    if num_pr is None:
        return None
    return num_pr.ilvl.val if num_pr.ilvl is not None else 0


def _texts(doc_or_path):
    return [" ".join(p.text.split()) for p in _open(doc_or_path).paragraphs]


def _first_run_format(paragraph):
    runs = paragraph.runs
    if runs and runs[0]._r.rPr is not None:
        return deepcopy(runs[0]._r.rPr)
    return None


def _rewrite(paragraph, text, run_format):
    for child in list(paragraph._p):
        if child.tag != qn("w:pPr"):
            paragraph._p.remove(child)
    run = paragraph.add_run(text)
    if run_format is not None:
        run._r.insert(0, run_format)
    return paragraph


def outline(doc_or_path):
    """Print every paragraph as `[index] style | list level | text`."""
    for index, paragraph in enumerate(_open(doc_or_path).paragraphs):
        level = _list_level(paragraph)
        level_label = "-" if level is None else f"L{level}"
        print(f"[{index}] {paragraph.style.name} | {level_label} | {paragraph.text}")


def set_text(doc, index, text):
    """Replace the text of paragraph `index`, keeping its formatting."""
    paragraph = doc.paragraphs[index]
    return _rewrite(paragraph, text, _first_run_format(paragraph))


def insert_after(doc, index, text, like=None):
    """Insert a paragraph after `index`, formatted like paragraph `like` (default: `index`)."""
    anchor = doc.paragraphs[index]
    template = doc.paragraphs[index if like is None else like]
    element = deepcopy(template._p)
    anchor._p.addnext(element)
    return _rewrite(
        Paragraph(element, anchor._parent), text, _first_run_format(template)
    )


def delete(doc, indexes):
    """Remove the paragraphs at `indexes`."""
    elements = [doc.paragraphs[index]._p for index in indexes]
    for element in elements:
        element.getparent().remove(element)


def highlight(doc, index, color="YELLOW"):
    """Highlight paragraph `index`. Colors: YELLOW, BRIGHT_GREEN, TURQUOISE, PINK, RED."""
    for run in doc.paragraphs[index].runs:
        run.font.highlight_color = getattr(WD_COLOR_INDEX, color)


def compare(path_a, path_b):
    """Print the paragraph-level differences between two documents."""
    a, b = _texts(path_a), _texts(path_b)
    matcher = difflib.SequenceMatcher(a=a, b=b, autojunk=False)
    for tag, a1, a2, b1, b2 in matcher.get_opcodes():
        if tag == "equal":
            continue
        for index in range(a1, a2):
            if a[index]:
                print(f"only in A [{index}]: {a[index]}")
        for index in range(b1, b2):
            if b[index]:
                print(f"only in B [{index}]: {b[index]}")
        print("---")


def missing_paragraphs(result_path, *input_paths):
    """Print and return input paragraphs whose text is not in the result."""
    result = set(_texts(result_path))
    missing = []
    for path in input_paths:
        for index, text in enumerate(_texts(path)):
            if text and text not in result:
                missing.append((path, index, text))
                print(f"missing from result: {path} [{index}]: {text}")
    if not missing:
        print("Every input paragraph is in the result.")
    return missing
