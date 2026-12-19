from pathlib import Path
import pypdfium2 as pdfium
from pypdf import PdfReader
WORK=Path(r"C:/Users/shash/AppData/Local/Temp/aegis_manuscript_20261218")
for name in ("template","anonymous","with_authors","author_details"):
    file=WORK/(name+".pdf")
    if not file.exists():continue
    folder=WORK/(name+"_pages");folder.mkdir(exist_ok=True)
    pdf=pdfium.PdfDocument(str(file))
    for i in range(len(pdf)):
        page=pdf[i]
        page.render(scale=1.5).to_pil().save(folder/f"page-{i+1}.png")
        text=page.get_textpage().get_text_range()
        print(name,i+1,len(text),repr(text[:80]),repr(text[-65:]))
