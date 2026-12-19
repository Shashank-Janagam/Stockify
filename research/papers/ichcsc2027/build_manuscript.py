from pathlib import Path
import copy,hashlib,io,json,re
from zipfile import ZipFile
from docx import Document
from docx.shared import Inches,Pt
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from PIL import Image,ImageDraw,ImageFont
ROOT=Path(r"C:/Users/shash/OneDrive/Documents/IOMP/Stockify")
BASE=ROOT/"research/papers/ichcsc2027"
WORK=Path(r"C:/Users/shash/AppData/Local/Temp/aegis_manuscript_20261218")
WORK.mkdir(exist_ok=True)
TEMPLATE=WORK/"springer_template.docx"
title="Adaptive AEGIS: Validating AI-Assisted Trading Strategies from Specification to Paper Execution"
authors=json.loads((BASE/"AUTHORS_PRIVATE.json").read_text())["authors"]
content=json.loads((BASE/"manuscript_content.json").read_text(encoding="utf8"))
abstract=(BASE/"ABSTRACT_DRAFT.md").read_text().split("## Abstract")[1].split("## Keywords")[0].strip()
abstract=" ".join(abstract.split())
before=json.loads((ROOT/"research/strategy_audit_20261217/results/summary.json").read_text())
after=json.loads((ROOT/"research/strategy_audit_20261217/results_corrected/summary.json").read_text())
assert before["validator_contract_pass"]==33 and after["validator_contract_pass"]==40
fontpath=r"C:/Windows/Fonts/arial.ttf"
font=lambda n:ImageFont.truetype(fontpath,n)
def center(draw,xy,text,f,fill="black"):
    box=draw.textbbox((0,0),text,font=f)
    draw.text((xy[0]-(box[2]-box[0])/2,xy[1]-(box[3]-box[1])/2),text,font=f,fill=fill)
# Explanatory architecture drawn locally, no external visual assets.
im=Image.new("RGB",(1400,640),"white");d=ImageDraw.Draw(im)
boxes=[(180,20,1220,105,"Natural-language request and conversation context"),
       (180,145,1220,230,"Adaptive routing and model-assisted draft"),
       (180,270,1220,355,"Editable rules and explicit human confirmation"),
       (180,395,1220,480,"Strict strategy, parameter and risk validation")]
for x0,y0,x1,y1,text in boxes:
    d.rectangle((x0,y0,x1,y1),outline="black",width=3)
    center(d,((x0+x1)/2,(y0+y1)/2-3),text,font(30))
for a,b in zip(boxes,boxes[1:]):
    x=700;y0=a[3];y1=b[1]
    d.line((x,y0,x,y1-5),fill="black",width=3);d.polygon([(x,y1),(x-8,y1-12),(x+8,y1-12)],fill="black")
for x0,x1,text in [(40,670,"Historical backtest"),(730,1360,"Paper execution decisions")]:
    d.rectangle((x0,545,x1,625),outline="black",width=3)
    center(d,((x0+x1)/2,582),text,font(29))
d.line((700,480,700,515,355,515,355,540),fill="black",width=3)
d.line((700,515,1045,515,1045,540),fill="black",width=3)
for x in (355,1045):d.polygon([(x,545),(x-8,533),(x+8,533)],fill="black")
im.save(WORK/"architecture.png")
# A compact, readable scientific chart suitable for the template's text width.
im=Image.new("RGB",(1400,720),"white");d=ImageDraw.Draw(im)
labels=["Validation (40)","Backtest contract (40)","Exact signals (32)","Paper decisions (32)"]
bvalues=[33/40,32/40,8/32,4/32];avals=[1.,1.,1.,1.]
left=430;right=1260;top=80
for j,tick in enumerate([0,.25,.5,.75,1]):
    x=int(left+(right-left)*tick)
    d.line((x,top-10,x,top+480),fill="#dddddd",width=2)
    center(d,(x,top+520),f"{int(tick*100)}%",font(27))
for i,label in enumerate(labels):
    y=top+30+i*120
    d.text((15,y+15),label,font=font(29),fill="black")
    for offset,value,color in [(0,bvalues[i],"#6d7682"),(43,avals[i],"#175880")]:
        d.rectangle((left,y+offset,left+(right-left)*value,y+offset+31),fill=color)
        d.text((left+(right-left)*value+9,y+offset-2),f"{value*100:.1f}",font=font(26),fill="black")
d.rectangle((450,655,485,680),fill="#6d7682");d.text((500,650),"Initial implementation",font=font(28),fill="black")
d.rectangle((880,655,915,680),fill="#175880");d.text((930,650),"Corrected",font=font(28),fill="black")
im.save(WORK/"results.png")
refs=[
("Yao, S., Zhao, J., Yu, D., Du, N., Shafran, I., Narasimhan, K., Cao, Y.: ReAct: Synergizing Reasoning and Acting in Language Models. In: International Conference on Learning Representations (2023).","https://doi.org/10.48550/arXiv.2210.03629"),
("Yang, H., et al.: FinRobot: An Open-Source AI Agent Platform for Financial Applications using Large Language Models. arXiv:2405.14767 (2024).","https://doi.org/10.48550/arXiv.2405.14767"),
("Xiao, Y., Sun, E., Luo, D., Wang, W.: TradingAgents: Multi-Agents LLM Financial Trading Framework. arXiv:2412.20138, version 7 (2025).","https://doi.org/10.48550/arXiv.2412.20138"),
("Li, H., et al.: INVESTORBENCH: A Benchmark for Financial Decision-Making Tasks with LLM-based Agent. In: Proceedings of ACL, vol. 1, pp. 2509–2525 (2025).","https://doi.org/10.18653/v1/2025.acl-long.126"),
("Yu, T., et al.: Spider: A Large-Scale Human-Labeled Dataset for Complex and Cross-Domain Semantic Parsing and Text-to-SQL Task. In: Proceedings of EMNLP (2018).","https://aclanthology.org/D18-1425/"),
("Barr, E.T., Harman, M., McMinn, P., Shahbaz, M., Yoo, S.: The Oracle Problem in Software Testing: A Survey. IEEE Transactions on Software Engineering 41(5), 507–525 (2015).","https://doi.org/10.1109/TSE.2014.2372785"),
("Amershi, S., et al.: Guidelines for Human-AI Interaction. In: Proceedings of CHI (2019).","https://doi.org/10.1145/3290605.3300233")]
def no_number(p):
    props=p._p.get_or_add_pPr()
    num=OxmlElement("w:numPr");item=OxmlElement("w:numId");item.set(qn("w:val"),"0");num.append(item);props.append(num)
def newdoc():
    doc=Document(TEMPLATE)
    body=doc._element.body
    for item in list(body):
        if item.tag!=qn("w:sectPr"):body.remove(item)
    for section in doc.sections:
        for part in (section.header,section.first_page_header,section.even_page_header,
                     section.footer,section.first_page_footer,section.even_page_footer):
            for p in part.paragraphs:p.clear()
    props=doc.core_properties
    props.author="";props.last_modified_by="";props.title=title;props.subject="Strategy validation and execution consistency"
    props.comments="";props.keywords="Agentic AI; strategy validation; paper trading";props.identifier=""
    return doc
def paragraph(doc,text,style="Normal"):
    p=doc.add_paragraph(style=style);no_number(p);p.add_run(text)
    p.paragraph_format.widow_control=True
    p.paragraph_format.keep_with_next=False
    return p
def link(p,text,url):
    relation=p.part.relate_to(url,RT.HYPERLINK,is_external=True)
    h=OxmlElement("w:hyperlink");h.set(qn("r:id"),relation)
    r=OxmlElement("w:r");t=OxmlElement("w:t");t.text=text;r.append(t);h.append(r);p._p.append(h)
def table(doc,caption,headers,rows,widths):
    p=paragraph(doc,caption,"tablecaption");p.paragraph_format.keep_with_next=True
    t=doc.add_table(rows=1,cols=len(headers))
    t.autofit=False
    for col,width in zip(t.columns,widths):col.width=Inches(width)
    for cell,text in zip(t.rows[0].cells,headers):
        cell.text=text
    for row in rows:
        cells=t.add_row().cells
        for cell,text in zip(cells,row):cell.text=str(text)
    for i,row in enumerate(t.rows):
        trpr=row._tr.get_or_add_trPr()
        keep=OxmlElement("w:cantSplit");trpr.append(keep)
        if i==0:
            repeat=OxmlElement("w:tblHeader");trpr.append(repeat)
        for cell,width in zip(row.cells,widths):
            cell.width=Inches(width)
            for p in cell.paragraphs:
                p.paragraph_format.space_after=Pt(3);p.paragraph_format.space_before=Pt(3)
                p.paragraph_format.keep_with_next=False
                for run in p.runs:
                    run.font.name="Times New Roman";run.font.size=Pt(9)
                    run.bold=i==0
    borders=OxmlElement("w:tblBorders")
    for key in ("top","bottom","insideH"):
        line=OxmlElement("w:"+key);line.set(qn("w:val"),"single");line.set(qn("w:sz"),"4");line.set(qn("w:color"),"B0B0B0");borders.append(line)
    t._tbl.tblPr.append(borders)
    return t
def figure(doc,name,caption):
    p=paragraph(doc,"","image");p.alignment=WD_ALIGN_PARAGRAPH.CENTER;p.paragraph_format.keep_with_next=True
    shape=p.add_run().add_picture(str(WORK/(name+".png")),width=Inches(4.82))
    shape._inline.docPr.set("descr",caption)
    p=paragraph(doc,caption,"figurecaption");p.paragraph_format.keep_with_next=False
def build(named=False):
    doc=newdoc()
    paragraph(doc,title,"papertitle")
    if named:
        p=paragraph(doc,", ".join(a["name"] for a in authors),"author")
        p=paragraph(doc,"Department of Computer Science and Engineering\nCVR College of Engineering, Hyderabad, India","address")
        p=paragraph(doc,"\n".join(a["email"] for a in authors),"address")
    paragraph(doc,"Abstract. "+abstract,"abstract")
    paragraph(doc,"Keywords: Agentic AI, financial decision support, strategy validation, semantic consistency, paper trading","keywords")
    first=True
    for kind,text in content:
        if kind in ("h1","h2"):
            p=paragraph(doc,text,"heading1" if kind=="h1" else "heading2")
            p.paragraph_format.keep_with_next=True;first=True
        elif kind=="p":
            paragraph(doc,text,"p1a" if first else "Normal");first=False
        elif kind=="eq":
            p=paragraph(doc,"","equation");p.alignment=WD_ALIGN_PARAGRAPH.CENTER
            math=OxmlElement("m:oMath");run=OxmlElement("m:r");token=OxmlElement("m:t")
            token.text=text;run.append(token);math.append(run);p._p.append(math)
            p.paragraph_format.space_before=Pt(3);p.paragraph_format.space_after=Pt(3)
        elif kind=="figure":
            figure(doc,text,("Fig. 1. Strategy workflow. The measured boundary begins with structured configurations; model generation and human review are unmeasured."
                            if text=="architecture" else "Fig. 2. Conformance before and after correction on the frozen fixture. Paper decisions use independently computed reference signals."))
            first=True
        elif text=="cases":
            table(doc,"Table 1. Frozen case categories and expected behavior.",
                ["Category","Cases","Target"],
                [("Indicators",8,"Thresholds and MACD components"),("Crossovers",6,"Prior/current-bar transitions"),
                 ("Multiple indicators",8,"AND/OR combinations"),("Risk management",6,"Fixed/trailing stops, including 0.5%"),
                 ("Nested logic",4,"Grouped Boolean conditions"),("Ambiguity",8,"Reject or clarify incomplete rules")],[1.4,.65,2.77])
            first=True
        elif text=="results":
            table(doc,"Table 2. Recorded outcomes against unchanged expectations.",
                  ["Metric","Initial","Corrected"],
                  [("Validation contract","33/40 (82.5%)","40/40 (100%)"),
                   ("Backtest contract","32/40 (80.0%)","40/40 (100%)"),
                   ("Exact signal vectors","8/32 (25.0%)","32/32 (100%)"),
                   ("Mean signal agreement","88.52%","100%"),
                   ("Paper + reference signals","4/32 (12.5%)","32/32 (100%)"),
                   ("Paper + engine signals","4/32 (12.5%)","32/32 (100%)"),
                   ("Silent rule alterations","11/40 (27.5%)","0/40 (0%)")],[2.3,1.26,1.26])
            first=True
    for i,(entry,url) in enumerate(refs,1):
        p=paragraph(doc,f"[{i}] "+entry+" ","referenceitem");link(p,url,url)
    filename=WORK/("AEGIS_ICHCSC2027_With_Authors.docx" if named else "AEGIS_ICHCSC2027_Anonymous.docx")
    doc.save(filename)
    return filename
paths=[build(False),build(True)]
doc=newdoc()
paragraph(doc,"Author Details","papertitle")
paragraph(doc,title,"p1a")
for a in authors:
    p=paragraph(doc,a["name"]+(" (Guide)" if a.get("role")=="Guide" else ""),"heading2")
    p.paragraph_format.keep_with_next=True
    paragraph(doc,a["department"]+"\n"+a["institution"]+"\n"+a["city"]+", "+a["country"]+"\n"+a["email"],"address")
doc.core_properties.title="Author details"
authorfile=WORK/"AEGIS_ICHCSC2027_Author_Details.docx";doc.save(authorfile);paths.append(authorfile)
# Template contract, separate from the manuscript.
(WORK/"artifact.md").write_text(
    "Reference: official conference-linked splnproc1703 Word proceedings template.\n"
    "The original macro-enabled file is retained unmodified. The working copy strips VBA and custom UI.\n"
    "Page: A4, 11906 x 16838 twips. Margins: top/bottom 2948, left/right 2494 twips.\n"
    "Normal: Times New Roman 10 pt. Title: 14 pt. Main headings: 12 pt. Abstract/captions/references: 9 pt.\n"
    "Named template styles and page geometry are retained. Default template header text is removed for anonymity.\n"
    "New article content replaces sample article slots. Native tables, equations and editable paragraphs are used.\n"
    "No manual page breaks are inserted. Initial manuscript omits author identity. Numbering is explicit.\n")
# Verify content and removal of macros and author identifiers.
for path in paths:
    with ZipFile(path) as z:
        assert not any("vbaproject" in name.lower() for name in z.namelist())
        if "Anonymous" in path.name:
            xml=z.read("word/document.xml").decode()
            assert all(a["name"] not in xml and a["email"] not in xml for a in authors)
print("Words",len(" ".join(text for _,text in content).split())+len(abstract.split()))
print("\n".join(str(p) for p in paths))
