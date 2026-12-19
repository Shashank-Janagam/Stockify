# ICHCSC 2027 submission brief

Verified against official pages on 18 December 2026.

## Confirmed requirements

- Conference, 12–13 February 2027 at UEM Jaipur, hybrid presentation.
- Full manuscript deadline, 19 December 2026. The official dates page does not specify the cut-off time or timezone.
- Acceptance notification, 19 January 2027.
- Camera-ready manuscript and registration deadline, 6 February 2027.
- Submit through https://cmt3.research.microsoft.com/ICHCSC2027
- Double-blind review. Remove author names, affiliations and identifying addresses from the manuscript.
- Regular paper limit is 10 pages, with at most two paid additional pages.
- The site says short and poster submissions are unavailable, although its following paragraph contains generic descriptions of them. Prepare a regular paper.
- The site links a Springer Word template and an Overleaf Springer Nature sn-article template.
  The Overleaf link requires login and the Word download could not be inspected through the research tool.
  Do not assume IEEE or LNCS formatting. Verify the linked template before typesetting the final submission.
- The organizers advertise presented papers in Springer Smart Innovation, Systems and Technologies.
  This is an organizer statement, not independent confirmation of a 2027 proceedings contract or a guarantee of indexing.
- Published Indian student registration fee is INR 6,000, payable after acceptance. Verify current payment details directly before paying.

Official sources

- https://ichcsc.uem.edu.in/submissions/
- https://ichcsc.uem.edu.in/important-dates/
- https://ichcsc.uem.edu.in/call-for-papers/
- https://ichcsc.uem.edu.in/registration/

## Recommended positioning

Primary fit is Track 1, Human-Centric Computing, under Agentic AI and Explainable,
Trustworthy, Responsible AI. Track 3 Decision Support is a secondary fit.

Working title

Adaptive AEGIS: Validating AI-Assisted Trading Strategies from Specification to Paper Execution

The main contribution should be the validation and execution-consistency architecture,
its failure taxonomy and a reproducible specification-boundary evaluation.
Describe the hybrid Text-to-SQL and multi-agent system as the surrounding architecture.
Do not claim superior Text-to-SQL performance from the strategy experiment.

## Paper plan within ten pages

1. Introduction and contributions, approximately one page.
2. Related work, approximately one page, with verified primary references.
3. Architecture and validation contracts, approximately two pages.
4. Frozen evaluation protocol and independent oracle, approximately one and a half pages.
5. Results and failure analysis, approximately two pages.
6. Limitations, conclusions and references, approximately two and a half pages.

This allocation is provisional until the official linked template is inspected.

## Evidence available

Use the frozen 40-case configuration evaluation and its original and corrected raw traces.
Validation contracts improved from 33/40 to 40/40.
Backtest response contracts improved from 32/40 to 40/40.
Exact signal vectors improved from 8/32 to 32/32.
Paper decisions improved from 4/32 to 32/32.
The original four paper matches required no trades.
All 28 cases requiring trade activity match after correction.

The fixes were developed after examining these cases. Report the corrected scores as
regression conformance, not held-out accuracy. Do not describe these counts as LLM accuracy,
profitability or statistically independent market trials.
There was no human-participant study. Human review is a system design feature.

Model accuracy, provider latency and billed token usage were not measured.
The whole live feed and brokerage path was not exercised. The paper decision block was
tested in isolation. Before traces and source hashes exist; a complete source snapshot of
the pre-change uncommitted tree does not exist.

## Submission readiness

An abstract and evidence-based manuscript can be drafted now. Final submission still requires
verified related work, complete writing, template formatting, figure and reference review,
anonymization including PDF metadata, and author review. Uploading a draft is a separate
external action. No submission, registration or payment has been performed.
