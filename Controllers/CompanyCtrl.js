import { pool } from "../Config/dbConnect.js";
import fs from "fs";
import jwt from "jsonwebtoken";
import cloudinary from "../cloudinary/cloudinary.js";

const parsePositiveTenantId = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const resolveOptionalTenantId = (req) => {
  const direct = parsePositiveTenantId(
    req?.tenant_id ?? req?.user?.companyId ?? req?.user?.tenant_id
  );
  if (direct !== null) return direct;

  try {
    const authHeader = req?.headers?.authorization;
    const bearerToken = authHeader?.startsWith("Bearer ")
      ? authHeader.split(" ")[1]
      : null;
    const token = bearerToken || authHeader?.split(" ")[1] || req?.cookies?.token;
    if (!token || !process.env.JWT_SECRET) return null;
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return parsePositiveTenantId(decoded?.tenant_id ?? decoded?.companyId);
  } catch {
    return null;
  }
};

export const createCompany = async (req, res) => {
  try {
    const {
      company_name,
      address,
      short_name,
      trn,
      email,
      phone,
      bank_account_name,
      bank_name,
      iban,
      swift_code,
      tax_categories
    } = req.body;

    let company_logo = null;
    let company_stamp = null;

    // Upload company logo
    if (req.files?.company_logo) {
      const result = await cloudinary.uploader.upload(
        req.files.company_logo.tempFilePath,
        { folder: "company/logo" }
      );
      company_logo = result.secure_url;
      fs.unlinkSync(req.files.company_logo.tempFilePath);
    }

    // Upload company stamp
    if (req.files?.company_stamp) {
      const result = await cloudinary.uploader.upload(
        req.files.company_stamp.tempFilePath,
        { folder: "company/stamp" }
      );
      company_stamp = result.secure_url;
      fs.unlinkSync(req.files.company_stamp.tempFilePath);
    }

    const [response] = await pool.query(
      `INSERT INTO company_information
      (company_logo, company_stamp, company_name, address, short_name, trn,
       email, phone, bank_account_name, bank_name, iban, swift_code, tax_categories)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        company_logo,
        company_stamp,
        company_name || null,
        address || null,
        short_name || null,
        trn || null,
        email || null,
        phone || null,
        bank_account_name || null,
        bank_name || null,
        iban || null,
        swift_code || null,
        tax_categories ? JSON.stringify(tax_categories) : null
      ]
    );

    res.status(200).json({
      success: true,
      message: "Company information created successfully",
      id: response.insertId
    });
  } catch (error) {
    console.error("Create Company Error:", error);
    res.status(500).json({ message: error.message });
  }
};

export const getCompanyById = async (req, res) => {
  try {
    const { id } = req.params;

    const [[company]] = await pool.query(
      "SELECT * FROM company_information WHERE id=?",
      [id]
    );

    if (!company) {
      return res.status(404).json({ message: "Company not found" });
    }

    company.tax_categories = company.tax_categories
      ? JSON.parse(company.tax_categories)
      : [];

    res.json({ success: true, data: company });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const deleteCompany = async (req, res) => {
  try {
    const { id } = req.params;

    await pool.query(
      "DELETE FROM company_information WHERE id=?",
      [id]
    );

    res.json({ success: true, message: "Company deleted successfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const updateCompany = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      company_name,
      address,
      short_name,
      trn,
      email,
      phone,
      bank_account_name,
      bank_name,
      iban,
      swift_code,
      tax_categories
    } = req.body;

    let company_logo = null;
    let company_stamp = null;

    if (req.files?.company_logo) {
      const result = await cloudinary.uploader.upload(
        req.files.company_logo.tempFilePath,
        { folder: "company/logo" }
      );
      company_logo = result.secure_url;
      fs.unlinkSync(req.files.company_logo.tempFilePath);
    }

    if (req.files?.company_stamp) {
      const result = await cloudinary.uploader.upload(
        req.files.company_stamp.tempFilePath,
        { folder: "company/stamp" }
      );
      company_stamp = result.secure_url;
      fs.unlinkSync(req.files.company_stamp.tempFilePath);
    }

    await pool.query(
      `UPDATE company_information SET
        company_logo = COALESCE(?, company_logo),
        company_stamp = COALESCE(?, company_stamp),
        company_name=?,
        address=?,
        short_name=?,
        trn=?,
        email=?,
        phone=?,
        bank_account_name=?,
        bank_name=?,
        iban=?,
        swift_code=?,
        tax_categories=?
      WHERE id=?`,
      [
        company_logo,
        company_stamp,
        company_name,
        address,
        short_name,
        trn,
        email,
        phone,
        bank_account_name,
        bank_name,
        iban,
        swift_code,
        tax_categories ? JSON.stringify(tax_categories) : null,
        id
      ]
    );

    res.json({ success: true, message: "Company information updated" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};


export const getAdminDashboard = async (req, res) => {
  try {
    const tenantId = resolveOptionalTenantId(req);

    const projectTenantCondition =
      tenantId !== null
        ? " AND (p.company_id = ? OR p.company_id IS NULL)"
        : "";
    const jobTenantCondition =
      tenantId !== null
        ? " AND (COALESCE(j.company_id, p.company_id) = ? OR (j.company_id IS NULL AND p.company_id IS NULL))"
        : "";
    const estimateTenantCondition =
      tenantId !== null
        ? " AND (COALESCE(e.company_id, p.company_id) = ? OR (e.company_id IS NULL AND p.company_id IS NULL))"
        : "";
    const poTenantCondition =
      tenantId !== null
        ? " AND (COALESCE(po.company_id, e.company_id, p.company_id) = ? OR (po.company_id IS NULL AND e.company_id IS NULL AND p.company_id IS NULL))"
        : "";

    const cardParams =
      tenantId !== null
        ? [tenantId, tenantId, tenantId, tenantId, tenantId]
        : [];

    // ===== TOP CARDS =====
    const [[rawCards]] = await pool.query(
      `
      SELECT
        (SELECT COUNT(DISTINCT p.id)
         FROM projects p
         WHERE LOWER(REPLACE(REPLACE(REPLACE(TRIM(COALESCE(p.status, '')), '_', ''), '-', ''), ' ', '')) = 'inprogress'
         ${projectTenantCondition}) AS projectsInProgress,

        (SELECT COUNT(DISTINCT j.id)
         FROM jobs j
         LEFT JOIN projects p ON p.id = j.project_id
         WHERE LOWER(REPLACE(REPLACE(REPLACE(TRIM(COALESCE(j.job_status, '')), '_', ''), '-', ''), ' ', '')) = 'inprogress'
         ${jobTenantCondition}) AS jobsInProgress,

        0 AS jobsDueToday,

        (SELECT COUNT(DISTINCT e.id)
         FROM estimates e
         LEFT JOIN projects p ON p.id = e.project_id
         WHERE LOWER(TRIM(COALESCE(NULLIF(e.ce_po_status, ''), 'pending'))) = 'pending'
           AND NOT EXISTS (
             SELECT 1
             FROM purchase_orders po_exists
             WHERE po_exists.cost_estimation_id = e.id
           )
         ${estimateTenantCondition}) AS costEstimates,

        (SELECT COUNT(DISTINCT po.id)
         FROM purchase_orders po
         LEFT JOIN estimates e ON e.id = po.cost_estimation_id
         LEFT JOIN projects p ON p.id = COALESCE(po.project_id, e.project_id)
         WHERE LOWER(TRIM(COALESCE(NULLIF(e.ce_po_status, ''), 'pending'))) = 'received'
           AND LOWER(TRIM(COALESCE(NULLIF(e.ce_invoice_status, ''), 'pending'))) = 'pending'
           AND NOT EXISTS (
             SELECT 1
             FROM invoices inv
             WHERE inv.purchase_order_id = po.id
                OR (po.cost_estimation_id IS NOT NULL AND inv.estimate_id = po.cost_estimation_id)
           )
         ${poTenantCondition}) AS receivablePO,

        (SELECT COUNT(DISTINCT p.id)
         FROM projects p
         WHERE p.status = 'COMPLETED'
         ${projectTenantCondition}) AS completedProjects
      `,
      cardParams
    );

    const cards = {
      projectsInProgress: Number(rawCards?.projectsInProgress) || 0,
      jobsInProgress: Number(rawCards?.jobsInProgress) || 0,
      jobsDueToday: Number(rawCards?.jobsDueToday) || 0,
      costEstimates: Number(rawCards?.costEstimates) || 0,
      receivablePO: Number(rawCards?.receivablePO) || 0,
      completedProjects: Number(rawCards?.completedProjects) || 0,
    };

    const projectWhereClause =
      tenantId !== null ? "WHERE (p.company_id = ? OR p.company_id IS NULL)" : "";
    const projectQueryParams = tenantId !== null ? [tenantId] : [];

    // ===== PROJECT STATUS CHART =====
    const [projectStatus] = await pool.query(
      `
      SELECT 
        p.status,
        COUNT(*) AS count
      FROM projects p
      ${projectWhereClause}
      GROUP BY p.status
      `,
      projectQueryParams
    );

    // ===== RECENT ACTIVITY =====
    const [recentActivity] = await pool.query(
      `
      SELECT
        p.project_name,
        p.client_name,
        p.budget,
        p.currency,
        p.created_at
      FROM projects p
      ${projectWhereClause}
      ORDER BY p.created_at DESC
      LIMIT 5
      `,
      projectQueryParams
    );

    res.json({
      success: true,
      data: {
        cards,
        projectStatus,
        recentActivity
      }
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};
