"""讀取投影片上的 PowerPoint 註解。新舊兩種格式都支援。"""

from lxml import etree


def local(e):
    return etree.QName(e).localname if isinstance(e.tag, str) else ""


def authors(slide):
    """註解作者的編號對應到姓名。"""
    out = {}
    for rel in slide.part.package.main_document_part.rels.values():
        if not rel.is_external and rel.reltype.endswith(("/commentAuthors", "/authors")):
            for a in etree.fromstring(rel.target_part.blob):
                out[a.get("id")] = a.get("name") or ""
    return out


def comments(slide):
    out, who = [], None
    for rel in slide.part.rels.values():
        if rel.is_external or not rel.reltype.endswith("/comments"):
            continue
        who = authors(slide) if who is None else who
        for c in etree.fromstring(rel.target_part.blob).iter():
            if local(c) not in ("cm", "reply"):
                continue
            body = [x for x in c if local(x) in ("text", "txBody")]
            text = "\n".join("".join(t.text or "" for t in p.iter() if local(t) == "t") for b in body for p in b.iter() if local(p) == "p") if body and local(body[0]) == "txBody" else "".join(b.text or "" for b in body)
            if text.strip():
                out.append({"author": who.get(c.get("authorId"), ""), "text": text.strip(), "done": c.get("status") in ("resolved", "closed")})
    return out
