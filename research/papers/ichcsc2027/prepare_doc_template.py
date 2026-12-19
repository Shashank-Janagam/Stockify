from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from io import BytesIO
from docx import Document
from lxml import etree
WORK=Path(r"C:/Users/shash/AppData/Local/Temp/aegis_manuscript_20261218")
src=WORK/"official_template/splnproc1703.docm"
buffer=BytesIO()
with ZipFile(src) as original, ZipFile(buffer,"w",ZIP_DEFLATED) as clean:
    for name in original.namelist():
        if "vbaProject" in name or "vbaData" in name:continue
        data=original.read(name)
        if name=="[Content_Types].xml":
            tree=etree.fromstring(data)
            for node in list(tree):
                if "vba" in node.get("ContentType","").lower():tree.remove(node)
                elif node.get("PartName")=="/word/document.xml":
                    node.set("ContentType","application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml")
            data=etree.tostring(tree)
        elif name.endswith(".rels"):
            tree=etree.fromstring(data)
            for node in list(tree):
                if "vba" in node.get("Type","").lower() or "customui" in node.get("Target","").lower():tree.remove(node)
            data=etree.tostring(tree)
        clean.writestr(name,data)
target=WORK/"springer_template.docx"
target.write_bytes(buffer.getvalue())
doc=Document(target)
for key in ["Normal","p1a","papertitle","abstract","keywords","heading1","heading2","tablecaption","figurecaption","referenceitem"]:
    style=doc.styles[key]
    p=style.paragraph_format
    print(key,style.font.name,style.font.size.pt if style.font.size else None,
          p.space_before.pt if p.space_before else 0,p.space_after.pt if p.space_after else 0)
import importlib.util
print("matplotlib",bool(importlib.util.find_spec("matplotlib")))
