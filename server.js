const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const bcrypt = require("bcryptjs");
const path = require("path");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

const app = express();
const JWT_SECRET = "super-strong-secret-key";

// ---------------------------
// CORS (Render + Mobile)
// ---------------------------
app.use(cors({
  origin: "https://my-energy-app-ui.onrender.com",
  credentials: true,
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type"]
}));

app.use(express.json());
app.use(cookieParser());

// ---------------------------
// DATABASE SETUP
// ---------------------------
const dbPath = path.join(__dirname, "energy_db.sqlite");
const db = new sqlite3.Database(dbPath);

db.run(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT,
    email TEXT UNIQUE,
    password TEXT,
    location TEXT,
    role TEXT DEFAULT 'user'
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    appliances_json TEXT,
    total_kwh REAL,
    total_cost REAL,
    model_used TEXT,
    location TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

// Create default admin
db.get("SELECT * FROM users WHERE email = 'admin@energy.com'", (err, row) => {
  if (!row) {
    const pass = bcrypt.hashSync("Admin@123", 10);
    db.run(
      "INSERT INTO users (username, email, password, location, role) VALUES (?, ?, ?, ?, ?)",
      ["Admin", "admin@energy.com", pass, "Head Office", "admin"],
      () => console.log("✅ Default admin created")
    );
  }
});

// ---------------------------
// ✅ AUTH MIDDLEWARE WITH DEBUG LOGGING
// ---------------------------
function auth(req, res, next) {
  const token = req.cookies.session;
  
  console.log("🔍 Auth check - Path:", req.path);
  console.log("🔍 Cookie received:", token ? "Yes" : "No");

  if (!token) {
    console.log("❌ No token found");
    req.user = null;
    return next();
  }

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    console.log("✅ Token verified - User:", req.user.username, "Role:", req.user.role);
  } catch (e) {
    console.log("❌ Token verification failed:", e.message);
    req.user = null;
  }
  next();
}

app.use(auth);

// ---------------------------
// STATIC FILES
// ---------------------------
app.use(express.static(__dirname));

app.get("/", (req, res) => {
  if (!req.user) return res.redirect("/login.html");
  res.sendFile(path.join(__dirname, "index.html"));
});

// ---------------------------
// REGISTER
// ---------------------------
app.post("/register", (req, res) => {
  const { username, email, password, location } = req.body;

  const hashed = bcrypt.hashSync(password, 10);

  db.run(
    "INSERT INTO users (username, email, password, location) VALUES (?, ?, ?, ?)",
    [username, email, hashed, location || "Unknown"],
    (err) => {
      if (err) return res.json({ status: "error", message: "Email already exists" });
      res.json({ status: "ok", message: "Registration successful" });
    }
  );
});

// ---------------------------
// LOGIN (JWT Cookie)
// ---------------------------
app.post("/login", (req, res) => {
  const { email, password } = req.body;
  
  console.log("🔐 Login attempt for:", email);

  db.get("SELECT * FROM users WHERE email = ?", [email], (err, user) => {
    if (!user) {
      console.log("❌ User not found:", email);
      return res.json({ status: "error", message: "User not found" });
    }
    
    if (!bcrypt.compareSync(password, user.password)) {
      console.log("❌ Wrong password for:", email);
      return res.json({ status: "error", message: "Wrong password" });
    }

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role, location: user.location },
      JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.cookie("session", token, {
      httpOnly: true,
      secure: true,
      sameSite: "none",
      path: "/"
    });

    console.log("✅ Login successful - User:", user.username, "Role:", user.role);
    res.json({ status: "ok", role: user.role });
  });
});

// ---------------------------
// ✅ SESSION CHECK WITH DEBUG LOGGING
// ---------------------------
app.get("/me", (req, res) => {
  console.log("📍 /me endpoint hit");
  console.log("   User:", req.user ? req.user.username : "None");
  console.log("   Role:", req.user ? req.user.role : "None");
  
  if (!req.user) {
    console.log("❌ Returning: not logged in");
    return res.json({ logged_in: false });
  }

  console.log("✅ Returning: logged in");
  res.json({
    logged_in: true,
    username: req.user.username,
    role: req.user.role,
    location: req.user.location
  });
});

// ---------------------------
// SAVE HISTORY
// ---------------------------
app.post("/api/save_history", (req, res) => {
  if (!req.user)
    return res.json({ status: "error", message: "Not authenticated" });

  const { appliances_json, total_kwh, total_cost, model_used, location } = req.body;

  // Get current timestamp in IST (UTC+5:30)
  const now = new Date();
  const utcTime = now.getTime();
  const istOffset = 5.5 * 60 * 60 * 1000;
  const istTime = new Date(utcTime + istOffset);
  
  const year = istTime.getUTCFullYear();
  const month = String(istTime.getUTCMonth() + 1).padStart(2, '0');
  const day = String(istTime.getUTCDate()).padStart(2, '0');
  const hours = String(istTime.getUTCHours()).padStart(2, '0');
  const minutes = String(istTime.getUTCMinutes()).padStart(2, '0');
  const seconds = String(istTime.getUTCSeconds()).padStart(2, '0');
  
  const formattedTime = `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;

  db.run(
    "INSERT INTO history (user_id, appliances_json, total_kwh, total_cost, model_used, location, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [req.user.id, appliances_json, total_kwh, total_cost, model_used, location || req.user.location, formattedTime],
    (err) => {
      if (err) {
        console.error("Database error:", err);
        return res.json({ status: "error", message: "DB error" });
      }
      console.log(`✅ History saved with IST time: ${formattedTime}`);
      res.json({ status: "ok" });
    }
  );
});

// ---------------------------
// USER HISTORY
// ---------------------------
app.get("/user/history", (req, res) => {
  if (!req.user) return res.json({ status: "error", message: "Not logged in" });

  db.all("SELECT * FROM history WHERE user_id = ? ORDER BY id DESC", [req.user.id], (err, rows) => {
    res.json({ status: "ok", data: rows });
  });
});

// ---------------------------
// ADMIN – ALL HISTORY
// ---------------------------
app.get("/admin/history", (req, res) => {
  console.log("📍 /admin/history endpoint hit");
  console.log("   User:", req.user ? req.user.username : "None");
  console.log("   Role:", req.user ? req.user.role : "None");
  
  if (!req.user || req.user.role !== "admin") {
    console.log("❌ Unauthorized access attempt");
    return res.json({ status: "error", message: "Unauthorized" });
  }

  const q = `
    SELECT 
      history.id,
      history.user_id,
      history.total_kwh,
      history.total_cost,
      history.model_used,
      history.timestamp,
      COALESCE(history.location, users.location) as location,
      users.username,
      users.email
    FROM history
    LEFT JOIN users ON users.id = history.user_id
    ORDER BY history.id DESC
  `;

  db.all(q, [], (err, rows) => {
    if (err) {
      console.error("Admin history error:", err);
      return res.json({ status: "error", message: "Database error" });
    }
    console.log(`✅ Returning ${rows.length} history records`);
    res.json({ status: "ok", data: rows });
  });
});

// ---------------------------
// DELETE HISTORY (Admin)
// ---------------------------
app.delete("/admin/delete-history/:id", (req, res) => {
  if (!req.user || req.user.role !== "admin")
    return res.json({ status: "error", message: "Unauthorized" });

  db.run("DELETE FROM history WHERE id = ?", [req.params.id], () => {
    res.json({ status: "ok" });
  });
});

// ---------------------------
// LOGOUT
// ---------------------------
app.get("/logout", (req, res) => {
  res.clearCookie("session", {
    secure: true,
    sameSite: "none",
    path: "/"
  });
  res.json({ status: "ok" });
});

// ---------------------------
// START SERVER
// ---------------------------
app.listen(3001, () => {
  console.log("✅ Server running on port 3001");
  console.log("🔒 CORS enabled for: https://my-energy-app-ui.onrender.com");
});
  //console.log("🔒 CORS enabled for: https://my-energy-app-ui.onrender.com");


// const express = require("express");
// const sqlite3 = require("sqlite3").verbose();
// const bcrypt = require("bcryptjs");
// const path = require("path");
// const cors = require("cors");
// const jwt = require("jsonwebtoken");
// const cookieParser = require("cookie-parser");

// const app = express();
// const JWT_SECRET = "super-strong-secret-key";

// // ---------------------------
// // CORS (Render + Mobile)
// // ---------------------------
// app.use(cors({
//   origin: "https://my-energy-app-ui.onrender.com",
//   credentials: true,
//   methods: ["GET", "POST", "DELETE", "OPTIONS"],
//   allowedHeaders: ["Content-Type"]
// }));

// app.use(express.json());
// app.use(cookieParser());

// // ---------------------------
// // DATABASE SETUP
// // ---------------------------
// const dbPath = path.join(__dirname, "energy_db.sqlite");
// const db = new sqlite3.Database(dbPath);

// db.run(`
//   CREATE TABLE IF NOT EXISTS users (
//     id INTEGER PRIMARY KEY AUTOINCREMENT,
//     username TEXT,
//     email TEXT UNIQUE,
//     password TEXT,
//     location TEXT,
//     role TEXT DEFAULT 'user'
//   )
// `);

// // ✅ FIX: Added location column to history
// db.run(`
//   CREATE TABLE IF NOT EXISTS history (
//     id INTEGER PRIMARY KEY AUTOINCREMENT,
//     user_id INTEGER,
//     appliances_json TEXT,
//     total_kwh REAL,
//     total_cost REAL,
//     model_used TEXT,
//     location TEXT,
//     timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
//   )
// `);

// // Create default admin
// db.get("SELECT * FROM users WHERE email = 'admin@energy.com'", (err, row) => {
//   if (!row) {
//     const pass = bcrypt.hashSync("Admin@123", 10);
//     db.run(
//       "INSERT INTO users (username, email, password, location, role) VALUES (?, ?, ?, ?, ?)",
//       ["Admin", "admin@energy.com", pass, "Head Office", "admin"],
//       () => console.log("✅ Default admin created")
//     );
//   }
// });

// // ---------------------------
// // AUTH MIDDLEWARE
// // ---------------------------
// function auth(req, res, next) {
//   const token = req.cookies.session;

//   if (!token) {
//     req.user = null;
//     return next();
//   }

//   try {
//     req.user = jwt.verify(token, JWT_SECRET);
//   } catch (e) {
//     req.user = null;
//   }
//   next();
// }

// app.use(auth);

// // ---------------------------
// // STATIC FILES
// // ---------------------------
// app.use(express.static(__dirname));

// app.get("/", (req, res) => {
//   if (!req.user) return res.redirect("/login.html");
//   res.sendFile(path.join(__dirname, "index.html"));
// });

// // ---------------------------
// // REGISTER
// // ---------------------------
// app.post("/register", (req, res) => {
//   const { username, email, password, location } = req.body;

//   const hashed = bcrypt.hashSync(password, 10);

//   db.run(
//     "INSERT INTO users (username, email, password, location) VALUES (?, ?, ?, ?)",
//     [username, email, hashed, location || "Unknown"],
//     (err) => {
//       if (err) return res.json({ status: "error", message: "Email already exists" });
//       res.json({ status: "ok", message: "Registration successful" });
//     }
//   );
// });

// // ---------------------------
// // LOGIN (JWT Cookie)
// // ---------------------------
// app.post("/login", (req, res) => {
//   const { email, password } = req.body;

//   db.get("SELECT * FROM users WHERE email = ?", [email], (err, user) => {
//     if (!user) return res.json({ status: "error", message: "User not found" });
//     if (!bcrypt.compareSync(password, user.password))
//       return res.json({ status: "error", message: "Wrong password" });

//     const token = jwt.sign(
//       { id: user.id, username: user.username, role: user.role, location: user.location },
//       JWT_SECRET,
//       { expiresIn: "7d" }
//     );

//     res.cookie("session", token, {
//       httpOnly: true,
//       secure: true,
//       sameSite: "none",
//       path: "/"
//     });

//     res.json({ status: "ok", role: user.role });
//   });
// });

// // ---------------------------
// // SESSION CHECK
// // ---------------------------
// app.get("/me", (req, res) => {
//   if (!req.user) return res.json({ logged_in: false });

//   res.json({
//     logged_in: true,
//     username: req.user.username,
//     role: req.user.role,
//     location: req.user.location
//   });
// });

// // ---------------------------
// // ✅ FIX: SAVE HISTORY - Fixed field names
// // ---------------------------
// app.post("/api/save_history", (req, res) => {
//   if (!req.user)
//     return res.json({ status: "error", message: "Not authenticated" });

//   const { appliances_json, total_kwh, total_cost, model_used, location } = req.body;

//   // ✅ Get current timestamp in IST
//   const now = new Date();
//   const istOffset = 5.5 * 60 * 60 * 1000; // IST is UTC+5:30
//   const istTime = new Date(now.getTime() + istOffset).toISOString().slice(0, 19).replace('T', ' ');

//   db.run(
//     "INSERT INTO history (user_id, appliances_json, total_kwh, total_cost, model_used, location, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)",
//     [req.user.id, appliances_json, total_kwh, total_cost, model_used, location || req.user.location, istTime],
//     (err) => {
//       if (err) {
//         console.error("Database error:", err);
//         return res.json({ status: "error", message: "DB error" });
//       }
//       res.json({ status: "ok" });
//     }
//   );
// });

// // ---------------------------
// // USER HISTORY
// // ---------------------------
// app.get("/user/history", (req, res) => {
//   if (!req.user) return res.json({ status: "error", message: "Not logged in" });

//   db.all("SELECT * FROM history WHERE user_id = ? ORDER BY id DESC", [req.user.id], (err, rows) => {
//     res.json({ status: "ok", data: rows });
//   });
// });

// // ---------------------------
// // ✅ FIX: ADMIN – ALL HISTORY (with location)
// // ---------------------------
// app.get("/admin/history", (req, res) => {
//   if (!req.user || req.user.role !== "admin")
//     return res.json({ status: "error", message: "Unauthorized" });

//   const q = `
//     SELECT 
//       history.id,
//       history.user_id,
//       history.total_kwh,
//       history.total_cost,
//       history.model_used,
//       history.timestamp,
//       COALESCE(history.location, users.location) as location,
//       users.username,
//       users.email
//     FROM history
//     LEFT JOIN users ON users.id = history.user_id
//     ORDER BY history.id DESC
//   `;

//   db.all(q, [], (err, rows) => {
//     if (err) {
//       console.error("Admin history error:", err);
//       return res.json({ status: "error", message: "Database error" });
//     }
//     res.json({ status: "ok", data: rows });
//   });
// });

// // ---------------------------
// // DELETE HISTORY (Admin)
// // ---------------------------
// app.delete("/admin/delete-history/:id", (req, res) => {
//   if (!req.user || req.user.role !== "admin")
//     return res.json({ status: "error", message: "Unauthorized" });

//   db.run("DELETE FROM history WHERE id = ?", [req.params.id], () => {
//     res.json({ status: "ok" });
//   });
// });

// // ---------------------------
// // LOGOUT
// // ---------------------------
// app.get("/logout", (req, res) => {
//   res.clearCookie("session", {
//     secure: true,
//     sameSite: "none",
//     path: "/"
//   });
//   res.json({ status: "ok" });
// });

// // ---------------------------
// // START SERVER
// // ---------------------------
// app.listen(3001, () => {
//   console.log("✅ Server running on port 3001");
//   console.log("🔒 CORS enabled for: https://my-energy-app-ui.onrender.com");
// });