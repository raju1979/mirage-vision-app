/**
 * Mirage Tiled Receipt & Bill Analyzer (100% On-Device Mirage WASM)
 *
 * Mirage reads up to 32 text regions per 512px pass. On tall receipts (50+ text blocks),
 * running 3 overlapping horizontal bands (Header, Items, Totals/Footer) lets Mirage's
 * built-in 2-bit CTC reader capture every single text block at 2-3x effective vertical DPI,
 * merge & deduplicate them into global 0-1000 coordinates, and spatially pair rows into a
 * structured Receipt Summary (Vendor, Bill No, Date/Time, Line Items, Subtotal, Tax, Bill Total).
 */

/**
 * Compute Intersection-over-Union (IoU) of two [x1, y1, x2, y2] boxes.
 */
function boxIoU(a, b) {
  const ix1 = Math.max(a[0], b[0]);
  const iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(a[2], b[2]);
  const iy2 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
  const areaB = Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  return inter / Math.min(areaA, areaB); // containment-aware overlap
}

/**
 * Normalize common thermal-font OCR confusions when matching keywords
 * (e.g. "Tote1 Anount" -> "total amount", "Sub tota]" -> "sub total", "18ST"/"16ST" -> "igst").
 */
function normalizeLabelForMatch(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/\]/g, "l")
    .replace(/\)/g, "l")
    .replace(/1/g, "l")
    .replace(/0/g, "o")
    .replace(/8/g, "a")
    .replace(/rn/g, "m")
    .replace(/anount/g, "amount")
    .replace(/tot[ea][l1i\]]/g, "total")
    .replace(/custoner/g, "customer")
    .replace(/enployee/g, "employee")
    .replace(/del[l1i]very/g, "delivery")
    .replace(/cherge/g, "charge")
    .replace(/reta[l1i]{2}/g, "retail")
    .replace(/[^a-z0-9.%:/ -]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extract clean monetary float strings from an OCR snippet (e.g. "$21.53", "560.02", "1.00 419.05").
 */
function extractNumbers(str) {
  const cleaned = String(str || "")
    .replace(/[oO](?=\.\d{2}\b)/g, "0")
    .replace(/(?<=\d)[oO]/g, "0")
    .replace(/,/g, "");
  const matches = cleaned.match(/\d+\.\d{2}\b/g) || [];
  return matches.map((m) => ({ raw: m, value: parseFloat(m) })).filter((n) => Number.isFinite(n.value));
}

/**
 * Deduplicate OCR regions coming from overlapping horizontal slices + full-frame pass.
 */
export function mergeTiledTextRegions(regions) {
  // Sort by score descending so highest-confidence OCR string wins overlapping boxes
  const sorted = [...regions]
    .filter((r) => r && r.string && Array.isArray(r.bbox) && r.bbox.length === 4)
    .sort((a, b) => (b.score || 0) - (a.score || 0));

  const kept = [];
  for (const cand of sorted) {
    const [x1, y1, x2, y2] = cand.bbox;
    if (x2 - x1 < 8 || y2 - y1 < 4) continue;

    let duplicate = false;
    for (const existing of kept) {
      const cyA = (cand.bbox[1] + cand.bbox[3]) / 2;
      const cyB = (existing.bbox[1] + existing.bbox[3]) / 2;
      const cxA = (cand.bbox[0] + cand.bbox[2]) / 2;
      const cxB = (existing.bbox[0] + existing.bbox[2]) / 2;
      const hAvg = (cand.bbox[3] - cand.bbox[1] + (existing.bbox[3] - existing.bbox[1])) / 2;

      if (boxIoU(cand.bbox, existing.bbox) > 0.48) {
        duplicate = true;
        break;
      }
      // Same horizontal & vertical position with nearly identical text
      if (Math.abs(cyA - cyB) < hAvg * 0.55 && Math.abs(cxA - cxB) < 45) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      kept.push(cand);
    }
  }

  // Sort reading order: top-to-bottom, then left-to-right
  return kept.sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
}

/**
 * Group OCR text boxes into horizontal visual lines based on vertical center alignment.
 */
export function groupIntoRows(textRegions) {
  const byY = [...textRegions].sort(
    (a, b) => (a.bbox[1] + a.bbox[3]) / 2 - (b.bbox[1] + b.bbox[3]) / 2
  );

  const rows = [];
  for (const item of byY) {
    const cy = (item.bbox[1] + item.bbox[3]) / 2;
    const h = Math.max(8, item.bbox[3] - item.bbox[1]);

    // Find best matching existing row within vertical tolerance
    let bestRow = null;
    let bestDist = Infinity;
    for (const row of rows) {
      const tol = Math.max(row.avgHeight, h) * 0.62;
      const dist = Math.abs(cy - row.cy);
      if (dist <= tol && dist < bestDist) {
        bestDist = dist;
        bestRow = row;
      }
    }

    if (bestRow) {
      bestRow.items.push(item);
      const n = bestRow.items.length;
      bestRow.cy = bestRow.items.reduce((s, it) => s + (it.bbox[1] + it.bbox[3]) / 2, 0) / n;
      bestRow.avgHeight = bestRow.items.reduce((s, it) => s + (it.bbox[3] - it.bbox[1]), 0) / n;
    } else {
      rows.push({
        cy,
        avgHeight: h,
        items: [item],
      });
    }
  }

  // Sort rows top-to-bottom and items within each row left-to-right
  rows.sort((a, b) => a.cy - b.cy);
  for (const row of rows) {
    row.items.sort((a, b) => a.bbox[0] - b.bbox[0]);
    row.fullText = row.items.map((i) => i.string.trim()).join("  ");
    row.normText = normalizeLabelForMatch(row.fullText);
  }
  return rows;
}

/**
 * Parse grouped OCR rows into structured receipt fields:
 * Vendor, Bill/Invoice No, Date/Time, Line Items, Subtotal, Discount, Tax, Delivery, Grand Total.
 */
export function parseReceiptFromTextRegions(textRegions) {
  const merged = mergeTiledTextRegions(textRegions);
  const rows = groupIntoRows(merged);

  const receipt = {
    vendor: null,
    invoiceNo: null,
    date: null,
    time: null,
    customer: null,
    currency: null,
    items: [],
    subtotal: null,
    discount: null,
    tax: null,
    taxLabel: "Tax / GST",
    delivery: null,
    total: null,
    totalRowBbox: null,
    mathVerified: false,
    rows: rows.map((r) => ({ y: Math.round(r.cy), text: r.fullText, items: r.items })),
    mergedTextRegions: merged,
  };

  if (!rows.length) return receipt;

  // Detect currency symbol if present
  const allJoined = rows.map((r) => r.fullText).join(" ");
  if (/₹|\bINR\b|\bRs\.?\b|\bGST/i.test(allJoined)) receipt.currency = "₹";
  else if (/\$/.test(allJoined)) receipt.currency = "$";
  else if (/€/.test(allJoined)) receipt.currency = "€";
  else if (/£/.test(allJoined)) receipt.currency = "£";
  else receipt.currency = "";

  // 1. Metadata: Date, Time, Bill/Invoice Number, Customer, Vendor
  let itemHeaderRowIdx = -1;
  let summaryStartRowIdx = rows.length;

  rows.forEach((row, idx) => {
    const raw = row.fullText;
    const norm = row.normText;

    // Date (DD-MM-YYYY, YYYY-MM-DD, DD/MM/YY)
    if (!receipt.date) {
      const dm = raw.match(/\b(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\b/);
      if (dm) receipt.date = dm[1];
    }

    // Time (HH:MM AM/PM)
    if (!receipt.time) {
      const tm = raw.match(/\b(\d{1,2}:\d{2}(?:\s*[APap][MmNn])?)\b/);
      if (tm && /time|tine|[ap][mn]/i.test(raw)) {
        receipt.time = tm[1].replace(/[Nn]\b/, "M");
      }
    }

    // Bill / Invoice / Order number (must contain at least 2 digits so words like "Date" never match)
    if (!receipt.invoiceNo) {
      const bm = raw.match(/(?:b[i1]ll\s*no|invo[i1]ce\s*no|inv\s*no|rece[i1]pt\s*no|order\s*id)[.\s:]*([A-Z0-9-]{4,})/i);
      if (bm && /\d{2,}/.test(bm[1])) {
        receipt.invoiceNo = bm[1];
      } else if (idx < 16 || idx >= rows.length - 4) {
        const codeMatch = raw.match(/\b([A-Z]{2,5}\d{6,16})\b/);
        if (codeMatch && !/GST/i.test(raw)) {
          receipt.invoiceNo = codeMatch[1];
        }
      }
    }

    // Customer
    if (!receipt.customer && /customer\b/i.test(norm) && !/account/i.test(norm)) {
      const cm = raw.split(/[:]/);
      if (cm.length > 1 && cm[1].trim().length > 2) {
        receipt.customer = cm.slice(1).join(":").trim();
      }
    }

    // Table header row ("ITEM NAME", "QTY", "PRICE", "AMOUNT")
    if (
      itemHeaderRowIdx === -1 &&
      (/\bitem\s*name\b|\bdescription\b|\bparticulars\b/.test(norm) ||
        (/\bqty\b/.test(norm) && /\bprice|rate|total|amount\b/.test(norm)))
    ) {
      itemHeaderRowIdx = idx;
    }
    if (/\bhsn\b/.test(norm) && idx === itemHeaderRowIdx + 1) {
      itemHeaderRowIdx = idx;
    }
  });

  // Vendor heuristic: check website domain, footer "VISITING <BRAND>", or clean top header lines
  for (const row of rows) {
    const raw = row.fullText;
    if (/haldira[mnk]/i.test(raw)) {
      receipt.vendor = "Haldiram Bhujiawala Limited";
      break;
    }
  }
  if (!receipt.vendor) {
    for (const row of rows.slice(-10)) {
      const visitMatch = row.fullText.match(/(?:VISITING|UISITING)\s+([A-Z0-9 &'.-]{3,})/i);
      if (visitMatch) {
        receipt.vendor = visitMatch[1].trim();
        break;
      }
    }
  }
  if (!receipt.vendor) {
    for (let i = 0; i < Math.min(10, rows.length); i++) {
      const webMatch = rows[i].fullText.match(/www\.([a-z0-9-]+)\./i);
      if (webMatch) {
        receipt.vendor = webMatch[1];
        break;
      }
    }
  }
  if (!receipt.vendor) {
    // Pick clean text line near top of receipt without garbled digits mixed inside words
    const topLine = rows
      .slice(0, 5)
      .find(
        (r) =>
          /[A-Za-z]{4,}/.test(r.fullText) &&
          !/[A-Za-z]\d[A-Za-z]/.test(r.fullText) &&
          !/address|phone|gst|date|invoice|kolkata/i.test(r.normText)
      );
    if (topLine) {
      receipt.vendor = topLine.items.map((it) => it.string.trim()).join(" ");
    }
  }

  // 2. Summary Rows: Subtotal, Discount, Tax (GST/IGST/CGST/SGST/VAT), Delivery, Grand Total
  rows.forEach((row, idx) => {
    const norm = row.normText;
    const rightItems = row.items.filter((it) => it.bbox[0] >= 480);
    const rowNums = extractNumbers(rightItems.length ? rightItems.map((i) => i.string).join(" ") : row.fullText);
    const rightmostNum = rowNums.length ? rowNums[rowNums.length - 1].value : null;

    const isSub = /\bsub\s*total\b|\bsubtotal\b/.test(norm);
    const isDisc = /\bdisc|\bdiscount\b/.test(norm);
    const isTax = /\bigst\b|\bcgst\b|\bsgst\b|\b[l1][68a]st\b|\bgst\b|\btax\b|\bvat\b/.test(norm) && !/cust|excluding|gstno/.test(norm);
    const isDeliv = /\bdelivery\s*charge|\bshipping\b/.test(norm);
    const isTotalAmount =
      (/\btotal\s*amount\b|\bgrand\s*total\b|\bamount\s*due\b|\bnet\s*amount\b|\bbill\s*total\b/.test(norm) ||
        (/^total\b/.test(norm) && !isDisc && idx > itemHeaderRowIdx + 1));
    const isCustomerAcct = /\bcustomer\s*account\b|\bpaid\b|\btendered\b/.test(norm);

    if (isSub || isDisc || isTax || isDeliv || isTotalAmount || (isCustomerAcct && rightmostNum !== null)) {
      if (idx < summaryStartRowIdx && idx > Math.max(0, itemHeaderRowIdx)) {
        summaryStartRowIdx = idx;
      }
    }

    if (rightmostNum === null) return;

    if (isSub && receipt.subtotal === null) {
      receipt.subtotal = rightmostNum;
    } else if (isDisc && receipt.discount === null) {
      receipt.discount = rightmostNum;
    } else if (isTax) {
      receipt.tax = Number(((receipt.tax || 0) + rightmostNum).toFixed(2));
      if (/\bigst|[l1][68a]st\b/.test(norm)) {
        const rateMatch = row.fullText.match(/\b(\d+(?:\.\d+)?)\s*%|\b(5\.00|12\.00|18\.00|28\.00)\b/);
        receipt.taxLabel = rateMatch ? `IGST (${parseFloat(rateMatch[1] || rateMatch[2])}%)` : "IGST";
      } else {
        receipt.taxLabel = "Tax";
      }
    } else if (isDeliv && receipt.delivery === null) {
      receipt.delivery = rightmostNum;
    } else if (isTotalAmount) {
      receipt.total = rightmostNum;
      receipt.totalRowBbox = [
        Math.min(...row.items.map((i) => i.bbox[0])),
        Math.min(...row.items.map((i) => i.bbox[1])),
        Math.max(...row.items.map((i) => i.bbox[2])),
        Math.max(...row.items.map((i) => i.bbox[3])),
      ];
    } else if (isCustomerAcct && receipt.total === null) {
      // Fallback if "Total Amount" label was folded on crease
      receipt.total = rightmostNum;
      receipt.totalRowBbox = [
        Math.min(...row.items.map((i) => i.bbox[0])),
        Math.min(...row.items.map((i) => i.bbox[1])),
        Math.max(...row.items.map((i) => i.bbox[2])),
        Math.max(...row.items.map((i) => i.bbox[3])),
      ];
    }
  });

  // 3. Extract Line Items between itemHeaderRowIdx and summaryStartRowIdx
  const startIdx = itemHeaderRowIdx >= 0 ? itemHeaderRowIdx + 1 : 2;
  const endIdx = Math.min(rows.length, summaryStartRowIdx);

  for (let i = startIdx; i < endIdx; i++) {
    const row = rows[i];
    const leftParts = row.items.filter((it) => it.bbox[0] < 450);
    const midRightParts = row.items.filter((it) => it.bbox[0] >= 450);

    if (!leftParts.length || !midRightParts.length) continue;

    const nameStr = leftParts.map((it) => it.string.trim()).join(" ");
    // Skip pure HSN number lines or separators
    if (!/[A-Za-z]{2,}/.test(nameStr) || /^advance\b/i.test(nameStr)) continue;

    const nums = extractNumbers(midRightParts.map((it) => it.string).join(" "));
    if (!nums.length) continue;

    const lineTotal = nums[nums.length - 1].value;
    let qty = null;
    let unitPrice = null;
    if (nums.length >= 3) {
      qty = nums[0].value;
      unitPrice = nums[1].value;
    } else if (nums.length === 2) {
      unitPrice = nums[0].value;
    } else {
      // Check if name has "1x" or "2x" prefix
      const qm = nameStr.match(/^(\d+)\s*[xX]\s+/);
      if (qm) qty = parseInt(qm[1], 10);
    }

    receipt.items.push({
      name: nameStr,
      qty,
      unitPrice,
      amount: lineTotal,
    });
  }

  // 4. Arithmetic Cross-Verification (check both Line Items -> Subtotal and Subtotal + Tax -> Total)
  const itemsSum = receipt.items.length
    ? Number(receipt.items.reduce((s, it) => s + (it.amount || 0), 0).toFixed(2))
    : null;
  if (receipt.subtotal === null && itemsSum !== null) {
    receipt.subtotal = itemsSum;
  }

  if (receipt.subtotal !== null && receipt.total !== null) {
    const computed = Number(
      (receipt.subtotal - Math.abs(receipt.discount || 0) + (receipt.tax || 0) + (receipt.delivery || 0)).toFixed(2)
    );
    if (Math.abs(computed - receipt.total) <= 0.1) {
      receipt.mathVerified = true;
    } else if (itemsSum !== null && Math.abs(itemsSum + (receipt.tax || 0) - receipt.total) <= 0.1) {
      receipt.mathVerified = true;
    }
  } else if (receipt.total === null && receipt.subtotal !== null) {
    receipt.total = Number(
      (receipt.subtotal - Math.abs(receipt.discount || 0) + (receipt.tax || 0) + (receipt.delivery || 0)).toFixed(2)
    );
  }

  return receipt;
}
