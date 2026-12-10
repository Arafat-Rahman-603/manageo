use qrcode::QrCode;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvoicePdfItem {
    pub description: String,
    pub quantity: f64,
    pub unit_price: f64,
    pub total: f64,
}

#[derive(Debug, Clone)]
pub struct InvoicePdfData {
    pub invoice_number: String,
    pub status: String,
    pub currency: String,
    pub subtotal: f64,
    pub tax_rate: f64,
    pub tax_amount: f64,
    pub discount_amount: f64,
    pub total_amount: f64,
    pub client_name: String,
    pub client_email: Option<String>,
    pub client_address: Option<String>,
    pub issue_date: String,
    pub due_date: Option<String>,
    pub notes: Option<String>,
    pub verification_url: String,
    pub items: Vec<InvoicePdfItem>,
}

fn escape_pdf_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            c if c.is_ascii() && !c.is_control() => out.push(c),
            '৳' => out.push_str("BDT "),
            '€' => out.push_str("EUR "),
            '£' => out.push_str("GBP "),
            _ => out.push(' '),
        }
    }
    out
}

/// Generates a clean, crisp PDF 1.4 document using Helvetica Type1 font and vector QR modules.
pub fn generate_invoice_pdf_bytes(data: &InvoicePdfData) -> Vec<u8> {
    let mut ops = String::new();

    // Header band
    ops.push_str("0.08 0.11 0.17 rg 0 742 595 100 re f\n");
    ops.push_str("BT /F2 22 Tf 1 1 1 rg 48 800 Td (MANAGEO INVOICE) Tj ET\n");
    ops.push_str(&format!(
        "BT /F1 11 Tf 0.78 0.84 0.92 rg 48 776 Td (#{}   Status: {}) Tj ET\n",
        escape_pdf_text(&data.invoice_number),
        escape_pdf_text(&data.status.to_uppercase())
    ));

    // Bill to & metadata
    ops.push_str("BT /F2 10 Tf 0.35 0.42 0.52 rg 48 712 Td (BILLED TO) Tj ET\n");
    ops.push_str(&format!(
        "BT /F2 12 Tf 0.1 0.14 0.2 rg 48 694 Td ({}) Tj ET\n",
        escape_pdf_text(&data.client_name)
    ));
    let mut y = 678.0f32;
    if let Some(email) = &data.client_email {
        if !email.trim().is_empty() {
            ops.push_str(&format!(
                "BT /F1 10 Tf 0.35 0.42 0.52 rg 48 {:.1} Td ({}) Tj ET\n",
                y,
                escape_pdf_text(email)
            ));
            y -= 14.0;
        }
    }
    if let Some(addr) = &data.client_address {
        if !addr.trim().is_empty() {
            ops.push_str(&format!(
                "BT /F1 10 Tf 0.35 0.42 0.52 rg 48 {:.1} Td ({}) Tj ET\n",
                y,
                escape_pdf_text(addr)
            ));
        }
    }

    ops.push_str(&format!(
        "BT /F1 10 Tf 0.25 0.3 0.38 rg 370 712 Td (Issue Date: {}) Tj ET\n",
        escape_pdf_text(&data.issue_date)
    ));
    if let Some(due) = &data.due_date {
        ops.push_str(&format!(
            "BT /F1 10 Tf 0.25 0.3 0.38 rg 370 696 Td (Due Date:   {}) Tj ET\n",
            escape_pdf_text(due)
        ));
    }

    // Table header
    let table_top = 626.0f32;
    ops.push_str(&format!("0.94 0.96 0.98 rg 48 {table_top} 499 24 re f\n"));
    ops.push_str(&format!(
        "BT /F2 9 Tf 0.2 0.25 0.35 rg 56 {:.1} Td (DESCRIPTION) Tj ET\n",
        table_top + 8.0
    ));
    ops.push_str(&format!(
        "BT /F2 9 Tf 0.2 0.25 0.35 rg 325 {:.1} Td (QTY) Tj ET\n",
        table_top + 8.0
    ));
    ops.push_str(&format!(
        "BT /F2 9 Tf 0.2 0.25 0.35 rg 390 {:.1} Td (RATE) Tj ET\n",
        table_top + 8.0
    ));
    ops.push_str(&format!(
        "BT /F2 9 Tf 0.2 0.25 0.35 rg 475 {:.1} Td (AMOUNT) Tj ET\n",
        table_top + 8.0
    ));

    let cur = escape_pdf_text(&data.currency);
    let mut row_y = table_top - 20.0;
    for item in data.items.iter().take(18) {
        ops.push_str(&format!(
            "BT /F1 10 Tf 0.12 0.16 0.24 rg 56 {:.1} Td ({}) Tj ET\n",
            row_y,
            escape_pdf_text(&item.description)
        ));
        ops.push_str(&format!(
            "BT /F1 10 Tf 0.12 0.16 0.24 rg 325 {:.1} Td ({:.2}) Tj ET\n",
            row_y, item.quantity
        ));
        ops.push_str(&format!(
            "BT /F1 10 Tf 0.12 0.16 0.24 rg 390 {:.1} Td ({} {:.2}) Tj ET\n",
            row_y, cur, item.unit_price
        ));
        ops.push_str(&format!(
            "BT /F1 10 Tf 0.12 0.16 0.24 rg 475 {:.1} Td ({} {:.2}) Tj ET\n",
            row_y, cur, item.total
        ));
        row_y -= 20.0;
    }

    // Divider + totals
    let tot_y = (row_y - 16.0).max(200.0);
    ops.push_str(&format!("0.85 0.88 0.92 RG 1 w 340 {:.1} m 547 {:.1} l S\n", tot_y + 22.0, tot_y + 22.0));
    ops.push_str(&format!(
        "BT /F1 10 Tf 0.25 0.3 0.38 rg 360 {:.1} Td (Subtotal:) Tj ET\n",
        tot_y
    ));
    ops.push_str(&format!(
        "BT /F1 10 Tf 0.1 0.14 0.2 rg 475 {:.1} Td ({} {:.2}) Tj ET\n",
        tot_y, cur, data.subtotal
    ));
    ops.push_str(&format!(
        "BT /F1 10 Tf 0.25 0.3 0.38 rg 360 {:.1} Td (Tax ({:.1}%):) Tj ET\n",
        tot_y - 16.0,
        data.tax_rate
    ));
    ops.push_str(&format!(
        "BT /F1 10 Tf 0.1 0.14 0.2 rg 475 {:.1} Td ({} {:.2}) Tj ET\n",
        tot_y - 16.0,
        cur,
        data.tax_amount
    ));
    ops.push_str(&format!(
        "BT /F1 10 Tf 0.25 0.3 0.38 rg 360 {:.1} Td (Discount:) Tj ET\n",
        tot_y - 32.0
    ));
    ops.push_str(&format!(
        "BT /F1 10 Tf 0.1 0.14 0.2 rg 475 {:.1} Td (-{} {:.2}) Tj ET\n",
        tot_y - 32.0,
        cur,
        data.discount_amount
    ));
    ops.push_str(&format!(
        "BT /F2 12 Tf 0.05 0.09 0.15 rg 360 {:.1} Td (TOTAL:) Tj ET\n",
        tot_y - 54.0
    ));
    ops.push_str(&format!(
        "BT /F2 12 Tf 0.05 0.09 0.15 rg 475 {:.1} Td ({} {:.2}) Tj ET\n",
        tot_y - 54.0,
        cur,
        data.total_amount
    ));

    if let Some(notes) = &data.notes {
        if !notes.trim().is_empty() {
            ops.push_str(&format!(
                "BT /F1 9 Tf 0.4 0.46 0.55 rg 48 160 Td (Notes: {}) Tj ET\n",
                escape_pdf_text(notes)
            ));
        }
    }

    // Vector QR code at bottom-left
    if let Ok(code) = QrCode::new(data.verification_url.as_bytes()) {
        let width = code.width();
        let qr_size = 76.0f32;
        let module = qr_size / (width as f32);
        let origin_x = 48.0f32;
        let origin_y = 64.0f32;
        ops.push_str("0.08 0.11 0.17 rg\n");
        for row in 0..width {
            for col in 0..width {
                if code[(col, row)] == qrcode::Color::Dark {
                    let x = origin_x + (col as f32) * module;
                    let y = origin_y + ((width - 1 - row) as f32) * module;
                    ops.push_str(&format!("{x:.2} {y:.2} {module:.2} {module:.2} re f\n"));
                }
            }
        }
        ops.push_str("BT /F1 8 Tf 0.35 0.42 0.52 rg 134 98 Td (Scan to verify invoice authenticity) Tj ET\n");
        ops.push_str(&format!(
            "BT /F1 8 Tf 0.35 0.42 0.52 rg 134 86 Td ({}) Tj ET\n",
            escape_pdf_text(&data.verification_url)
        ));
    }

    let stream_bytes = ops.into_bytes();
    let mut pdf = Vec::new();
    let mut offsets = vec![0usize];

    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    let push_obj = |pdf: &mut Vec<u8>, offsets: &mut Vec<usize>, num: usize, body: &[u8]| {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{num} 0 obj\n").as_bytes());
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    };

    push_obj(&mut pdf, &mut offsets, 1, b"<< /Type /Catalog /Pages 2 0 R >>");
    push_obj(&mut pdf, &mut offsets, 2, b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    push_obj(
        &mut pdf,
        &mut offsets,
        3,
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>",
    );

    let mut content_obj = format!("<< /Length {} >>\nstream\n", stream_bytes.len()).into_bytes();
    content_obj.extend_from_slice(&stream_bytes);
    content_obj.extend_from_slice(b"\nendstream");
    push_obj(&mut pdf, &mut offsets, 4, &content_obj);

    push_obj(
        &mut pdf,
        &mut offsets,
        5,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    );
    push_obj(
        &mut pdf,
        &mut offsets,
        6,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    );

    let xref_pos = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for off in offsets.iter().skip(1) {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    pdf
}

