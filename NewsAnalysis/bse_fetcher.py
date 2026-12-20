import requests
import logging
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse, parse_qs
from bs4 import BeautifulSoup

log = logging.getLogger(__name__)
IST = timezone(timedelta(hours=5, minutes=30))


def parse_company_filings(html, symbol):
    """Read dated public disclosures and retain only links to BSE filings."""
    page = BeautifulSoup(html, "html.parser")
    company = page.select_one("h1")
    rows = []
    for link in page.select("#company-announcements-tab li a[href]"):
        url = urlparse(link["href"])
        if (url.scheme, url.netloc, url.path.lower()) != (
            "https", "www.bseindia.com", "/stockinfo/annpdfopen.aspx"
        ):
            continue
        filename = parse_qs(url.query).get("Pname", [""])[0]
        stamp = link.select_one("time[datetime]")
        title = link.find(string=True, recursive=False)
        if not re.fullmatch(r"[a-fA-F0-9-]{36}\.pdf", filename) or not stamp or not title:
            continue
        try:
            date = datetime.fromisoformat(stamp["datetime"])
        except ValueError:
            continue
        if not date.tzinfo or not title.strip():
            continue
        rows.append({
            "bse_id": "screener:" + filename.lower(), "source": "Screener",
            "symbol": symbol, "company_name": company.get_text(strip=True) if company else symbol,
            "announced_at": date.astimezone(IST).replace(tzinfo=None).isoformat(),
            "headline": title.strip(), "summary": "", "category": "other",
            "sentiment": "neutral", "pdf_url": link["href"],
        })
    return rows


def fetch_company_filings(symbols):
    rows = []
    for symbol in symbols:
        if not re.fullmatch(r"[A-Z0-9&.-]+\.NS", symbol):
            continue
        try:
            response = requests.get(f"https://www.screener.in/company/{symbol[:-3]}/", timeout=10)
            if response.status_code in (403, 429):
                log.warning("Company feed unavailable (%s)", response.status_code)
                break
            response.raise_for_status()
            rows.extend(parse_company_filings(response.content, symbol))
        except requests.RequestException as exc:
            log.warning("Company feed failed for %s: %s", symbol, exc)
    return rows

def fetch_overall_market_announcements():
    """Fetches recent news and corporate filings for the overall market (last 50 announcements)."""
    url = "https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?strCat=-1&pageno=1&strPrevDate=&strScrip=&strSearch=P&strToDate=&strType=C"
    
    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        'Referer': 'https://www.bseindia.com/corporates/ann.html'
    }
    
    try:
        res = requests.get(url, headers=headers, timeout=10)
        res.raise_for_status()
        data = res.json()
        raw_news = data.get('Table', []) if isinstance(data, dict) else []
    except Exception as e:
        log.warning("BSE announcement request failed: %s", e)
        return []

    announcements = []
    for item in raw_news:
        try:
            date_str = item.get('NEWS_DT')
            pdf_link = item.get('ATTACHMENTNAME')
            pdf_url = f"https://www.bseindia.com/xml-data/corpfiling/AttachLive/{pdf_link}" if pdf_link else None
            
            # Try to extract the symbol from NSURL if possible
            nsurl = item.get('NSURL', '')
            symbol = ""
            if nsurl and "/" in nsurl:
                parts = [p for p in nsurl.split('/') if p]
                if len(parts) >= 2:
                    symbol = parts[-2].upper()
            
            company_name = item.get('SLONGNAME', '')
            if not symbol:
                symbol = company_name

            announcements.append({
                "bse_id": str(item.get('NEWSID')),
                "scrip_code": str(item.get('SCRIP_CD', '')),
                "symbol": symbol,
                "company_name": company_name,
                "headline": item.get('HEADLINE', ''),
                "summary": item.get('NEWSSUB', ''),
                "pdf_url": pdf_url,
                "announced_at": date_str,
                "category": "other",  
                "sentiment": "neutral" 
            })
        except Exception as e:
            print(f"Error parsing market announcement {item}: {e}")

    return announcements
