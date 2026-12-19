import { pool } from "../Config/dbConnect.js";
import fs from "fs";
import cloudinary from "../cloudinary/cloudinary.js";
import imagekit from "../imagekit.js";
import {
  normalizeNumericField,
  normalizeStoredLineItems,
  parseAmountByCurrency,
  roundCurrencyAmount,
} from "../utils/currencyCalculator.js";


const calculateReceivablePOFlags = (ce_po_status, ce_invoice_status) => {
  let to_be_invoiced = 0;
  let invoiced = 0;

  // PO received but invoice NOT created
  if (ce_po_status === "received" && ce_invoice_status === "pending") {
    to_be_invoiced = 1;
  }

  // Invoice created
  if (ce_po_status === "received" && ce_invoice_status === "received") {
    invoiced = 1;
  }

  return { to_be_invoiced, invoiced };
};

const PO_STATUS_SQL_EXPR =
  "LOWER(TRIM(COALESCE(NULLIF(e.ce_po_status, ''), 'pending')))";

const buildPurchaseOrderFilterConditions = ({
  projectId,
  query = {},
  poAlias = "po",
  includeStatus = true,
}) => {
  const conditions = [];
  const params = [];

  if (projectId !== undefined && projectId !== null && String(projectId).trim() !== "") {
    conditions.push(`${poAlias}.project_id = ?`);
    params.push(projectId);
  }

  const trimmedSearch = String(query.search ?? "").trim();
  if (trimmedSearch !== "") {
    const likePattern = `%${trimmedSearch.toLowerCase()}%`;
    conditions.push(`(
      LOWER(COALESCE(${poAlias}.po_number, '')) LIKE ?
      OR LOWER(COALESCE(CAST(e.estimate_no AS CHAR), '')) LIKE ?
      OR (e.estimate_no IS NOT NULL AND LOWER(CONCAT('ce-', CAST(e.estimate_no AS CHAR))) LIKE ?)
      OR LOWER(COALESCE(cs.name, '')) LIKE ?
      OR LOWER(COALESCE(p.project_name, '')) LIKE ?
      OR LOWER(COALESCE(CAST(p.project_no AS CHAR), '')) LIKE ?
    )`);
    params.push(
      likePattern,
      likePattern,
      likePattern,
      likePattern,
      likePattern,
      likePattern
    );
  }

  const trimmedClientId = String(query.client_id ?? "").trim();
  if (trimmedClientId !== "" && trimmedClientId.toLowerCase() !== "all") {
    conditions.push(`${poAlias}.client_id = ?`);
    params.push(trimmedClientId);
  }

  const trimmedClientName = String(query.client ?? "").trim();
  if (trimmedClientName !== "" && trimmedClientName.toLowerCase() !== "all") {
    conditions.push(`LOWER(TRIM(COALESCE(cs.name, ''))) = ?`);
    params.push(trimmedClientName.toLowerCase());
  }

  if (includeStatus) {
    const normalizedStatus = String(query.status ?? "").trim().toLowerCase();
    if (normalizedStatus === "pending" || normalizedStatus === "received") {
      conditions.push(`${PO_STATUS_SQL_EXPR} = ?`);
      params.push(normalizedStatus);
    }
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { whereClause, params };
};

const fetchFilteredPurchaseOrders = async ({ projectId = null, query = {} } = {}) => {
  const { whereClause, params } = buildPurchaseOrderFilterConditions({
    projectId,
    query,
    poAlias: "po",
    includeStatus: true,
  });

  const [rows] = await pool.query(
    `
      SELECT 
        po.*,
        p.project_name,
        p.project_no,
        cs.name AS client_name,
        e.id AS estimate_id,
        e.currency AS currency,
        e.estimate_no,
        e.ce_po_status,
        e.ce_invoice_status,
        ${PO_STATUS_SQL_EXPR} AS po_status
      FROM purchase_orders po
      LEFT JOIN estimates e
        ON e.id = po.cost_estimation_id
      LEFT JOIN projects p
        ON p.id = COALESCE(po.project_id, e.project_id)
      LEFT JOIN clients_suppliers cs 
        ON cs.id = COALESCE(po.client_id, e.client_id) AND cs.type = 'client'
      ${whereClause}
      ORDER BY po.id DESC
    `,
    params
  );

  // Deduplicate by po.id so joins can never inflate rows or counts
  const uniqueRows = [];
  const seenIds = new Set();
  for (const row of rows) {
    if (row.id !== undefined && row.id !== null) {
      if (seenIds.has(row.id)) continue;
      seenIds.add(row.id);
    }
    uniqueRows.push(row);
  }

  const data = uniqueRows.map((row) => {
    const normalizedPoStatus = String(
      row.po_status || row.ce_po_status || "pending"
    )
      .trim()
      .toLowerCase();

    return {
      ...row,
      po_status: normalizedPoStatus,
      po_amount: normalizeNumericField(row.po_amount, 2),
      ...calculateReceivablePOFlags(normalizedPoStatus, row.ce_invoice_status),
    };
  });

  // Compute pending count using DISTINCT po.id scoped by project/search/client (not status)
  const pendingCountFilter = buildPurchaseOrderFilterConditions({
    projectId,
    query,
    poAlias: "po_cnt",
    includeStatus: false,
  });
  const pendingCondition = `${PO_STATUS_SQL_EXPR} = 'pending'`;
  const pendingWhere = pendingCountFilter.whereClause
    ? `${pendingCountFilter.whereClause} AND ${pendingCondition}`
    : `WHERE ${pendingCondition}`;

  const [countRows] = await pool.query(
    `
      SELECT COUNT(DISTINCT po_cnt.id) AS pending_count
      FROM purchase_orders po_cnt
      LEFT JOIN estimates e
        ON e.id = po_cnt.cost_estimation_id
      LEFT JOIN projects p
        ON p.id = COALESCE(po_cnt.project_id, e.project_id)
      LEFT JOIN clients_suppliers cs
        ON cs.id = COALESCE(po_cnt.client_id, e.client_id) AND cs.type = 'client'
      ${pendingWhere}
    `,
    pendingCountFilter.params
  );

  const pendingCount = Number(countRows?.[0]?.pending_count ?? 0);

  return { data, pendingCount };
};

export const createPurchaseOrder = async (req, res) => {
  try {
    const {
      po_number,
      project_id,
      client_id,
      po_amount,
      po_date,
      cost_estimation_id
    } = req.body;
    console.log("po console", req.body);

    if (
      !po_number ||
      !project_id ||
      !client_id ||
      !po_amount ||
      !po_date ||
      !cost_estimation_id
    ) {
      return res.status(400).json({ message: "Required fields missing" });
    }

    /* ---------- Upload PO Document (Using ImageKit for better PDF reliability) ---------- */
    let po_document = null;
    if (req.files?.po_document) {
      const file = req.files.po_document;
      const result = await imagekit.upload({
        file: fs.readFileSync(file.tempFilePath),
        fileName: file.name,
        folder: "/purchase_orders",
      });
      po_document = result.url;
      fs.unlinkSync(file.tempFilePath);
    }

    const parsedPoAmount = roundCurrencyAmount(parseAmountByCurrency(po_amount), 2);

    /* ---------- Create PO ---------- */
    const [result] = await pool.query(
      `INSERT INTO purchase_orders
       (po_number, project_id, client_id, po_amount, po_date, po_document, cost_estimation_id)
       VALUES (?,?,?,?,?,?,?)`,
      [
        po_number,
        project_id,
        client_id,
        parsedPoAmount,
        po_date,
        po_document,
        cost_estimation_id
      ]
    );

    await pool.query(
      `UPDATE estimates SET ce_po_status = 'received' WHERE id = ?`,
      [cost_estimation_id]
    );

    res.status(201).json({
      success: true,
      message: "Purchase Order created successfully",
      id: result.insertId
    });

  } catch (error) {
    console.error("Create PO Error:", error);
    res.status(500).json({ message: error.message });
  }
};

export const getAllPurchaseOrders = async (req, res) => {
  try {
    const { data, pendingCount } = await fetchFilteredPurchaseOrders({
      query: req.query,
    });

    res.json({
      success: true,
      count: data.length,
      pending_count: pendingCount,
      data,
    });

  } catch (error) {
    console.error("Get All Purchase Orders Error:", error);
    res.status(500).json({ message: error.message });
  }
};

export const getPurchaseOrdersByProjectId = async (req, res) => {
  try {
    const { projectId } = req.params;
    if (!projectId) {
      return res.status(400).json({ message: "projectId is required" });
    }

    const { data, pendingCount } = await fetchFilteredPurchaseOrders({
      projectId,
      query: req.query,
    });

    res.json({
      success: true,
      count: data.length,
      pending_count: pendingCount,
      data,
    });

  } catch (error) {
    console.error("Get PO By Project Error:", error);
    res.status(500).json({ message: error.message });
  }
};

export const getPurchaseOrderById = async (req, res) => {
  try {
    const { id } = req.params;

    const [[po]] = await pool.query(`
      SELECT 
        po.*,
        p.project_name,
        p.project_no,
        cs.name AS client_name,
        e.id AS estimate_id,
        e.estimate_no,
        e.currency,
        e.vat_rate,
        e.notes,
        e.line_items
      FROM purchase_orders po
      LEFT JOIN projects p ON p.id = po.project_id
      LEFT JOIN clients_suppliers cs 
        ON cs.id = po.client_id AND cs.type = 'client'
      LEFT JOIN estimates e ON e.id = po.cost_estimation_id
      WHERE po.id = ?
    `, [id]);

    if (!po) {
      return res.status(404).json({ message: "Purchase Order not found" });
    }

    po.po_amount = normalizeNumericField(po.po_amount, 2);
    po.vat_rate = normalizeNumericField(po.vat_rate, 2);
    po.line_items = normalizeStoredLineItems(po.line_items, po.currency);

    res.json({ success: true, data: po });

  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updatePurchaseOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      po_number,
      project_id,
      client_id,
      po_amount,
      po_date
    } = req.body;

    let po_document = null;
    if (req.files?.po_document) {
      const file = req.files.po_document;
      const result = await imagekit.upload({
        file: fs.readFileSync(file.tempFilePath),
        fileName: file.name,
        folder: "/purchase_orders",
      });
      po_document = result.url;
      fs.unlinkSync(file.tempFilePath);
    }

    const parsedPoAmount = roundCurrencyAmount(parseAmountByCurrency(po_amount), 2);

    await pool.query(
      `UPDATE purchase_orders SET
        po_number = ?,
        project_id = ?,
        client_id = ?,
        po_amount = ?,
        po_date = ?,
        po_document = COALESCE(?, po_document)
      WHERE id = ?`,
      [
        po_number,
        project_id,
        client_id,
        parsedPoAmount,
        po_date,
        po_document,
        id
      ]
    );

    res.json({
      success: true,
      message: "Purchase Order updated successfully"
    });

  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const deletePurchaseOrder = async (req, res) => {
  try {
    const { id } = req.params;

    const [[po]] = await pool.query(
      `SELECT cost_estimation_id FROM purchase_orders WHERE id = ?`,
      [id]
    );

    if (!po) {
      return res.status(404).json({ message: "Purchase Order not found" });
    }

    await pool.query(`DELETE FROM purchase_orders WHERE id = ?`, [id]);

    // Rollback ONLY PO status
    await pool.query(
      `UPDATE estimates SET ce_po_status = 'pending' WHERE id = ?`,
      [po.cost_estimation_id]
    );

    res.json({
      success: true,
      message: "Purchase Order deleted & estimate rolled back"
    });

  } catch (error) {
    console.error("Delete PO Error:", error);
    res.status(500).json({ message: error.message });
  }
};


