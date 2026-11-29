
#!/usr/bin/env python3
# SQL Secret Scanner
# Original SQL is never modified.

import re
import sys
from pathlib import Path
from collections import Counter

REDACTED = "[REDACTED]"

PATTERNS = [
    (
        "Private key",
        re.compile(
            r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?"
            r"-----END [A-Z ]*PRIVATE KEY-----",
            re.DOTALL
        ),
        lambda m: REDACTED
    ),
    (
        "Database URL credentials",
        re.compile(
            r"(postgres(?:ql)?://)[^/\s:@'\"<>]+:"
            r"[^@\s'\"<>]+@",
            re.IGNORECASE
        ),
        lambda m: m.group(1) + REDACTED + "@"
    ),
    (
        "Sensitive assignment",
        re.compile(
            r"""(?i)
            (
              ["']?
              (?:password|passwd|pwd|secret|token|
                 api[_-]?key|service[_-]?role|anon[_-]?key|
                 database[_-]?url|connection[_-]?string|
                 authorization|credential|private[_-]?key|
                 access[_-]?key|refresh[_-]?token)
              ["']?
              \s*(?:=|:|=>)\s*
            )
            (["'])(.*?)(\2)
            """,
            re.VERBOSE
        ),
        lambda m: m.group(1) + m.group(2) + REDACTED + m.group(4)
    ),
    (
        "SQL role password",
        re.compile(
            r"""(?i)(\b(?:CREATE|ALTER)\s+ROLE\b.*?\bPASSWORD\s+)
            (["'])(.*?)(\2)""",
            re.VERBOSE
        ),
        lambda m: m.group(1) + m.group(2) + REDACTED + m.group(4)
    ),
    (
        "JWT token",
        re.compile(
            r"\beyJ[A-Za-z0-9_-]{10,}\."
            r"[A-Za-z0-9_-]{10,}\."
            r"[A-Za-z0-9_-]{10,}\b"
        ),
        lambda m: REDACTED
    ),
    (
        "GitHub token",
        re.compile(
            r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|"
            r"github_pat_[A-Za-z0-9_]{20,})\b"
        ),
        lambda m: REDACTED
    ),
    (
        "AWS access key",
        re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
        lambda m: REDACTED
    ),
    (
        "Stripe secret key",
        re.compile(r"\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b"),
        lambda m: REDACTED
    ),
]

def scan_and_redact(content):
    findings = []
    cleaned = content

    for label, pattern, replacer in PATTERNS:
        matches = list(pattern.finditer(cleaned))

        for match in matches:
            line_number = cleaned.count("\n", 0, match.start()) + 1
            findings.append((line_number, label))

        cleaned = pattern.sub(replacer, cleaned)

    findings.sort(key=lambda item: item[0])
    return cleaned, findings

def main():
    if len(sys.argv) < 2:
        print('Usage: python scan_sql.py "schema.sql"')
        return 1

    source = Path(sys.argv[1])

    if not source.is_file():
        print("ERROR: Input file not found.")
        return 1

    try:
        original = source.read_text(encoding="utf-8", errors="replace")
    except OSError:
        print("ERROR: Could not read input file.")
        return 1

    cleaned, findings = scan_and_redact(original)

    output_file = source.with_name(
        source.stem + "_REDACTED.sql"
    )
    report_file = source.with_name(
        source.stem + "_SCAN_REPORT.txt"
    )

    try:
        output_file.write_text(cleaned, encoding="utf-8")
        
        counts = Counter(label for _, label in findings)

        report = [
            "SQL SECURITY SCAN REPORT",
            "========================",
            f"Input file: {source.name}",
            f"Output file: {output_file.name}",
            f"Findings: {len(findings)}",
            "",
            "Detected categories:"
        ]

        if counts:
            for label, count in sorted(counts.items()):
                report.append(f"- {label}: {count}")
        else:
            report.append("- No known patterns detected.")

        report.extend([
            "",
            "Finding locations (line numbers only):"
        ])

        for line_number, label in findings:
            report.append(f"- Line {line_number}: {label}")

        report.extend([
            "",
            "IMPORTANT:",
            "This scanner cannot guarantee detection of every secret.",
            "Review the sanitized output before sharing it.",
            "The original input file was not modified."
        ])

        report_file.write_text(
            "\n".join(report),
            encoding="utf-8"
        )

    except OSError:
        print("ERROR: Could not write output files.")
        return 1

    print("SCAN COMPLETED")
    print(f"Findings: {len(findings)}")
    print(f"Sanitized SQL: {output_file.name}")
    print(f"Report: {report_file.name}")
    print("Original file unchanged.")

    return 0

if __name__ == "__main__":
    sys.exit(main())
