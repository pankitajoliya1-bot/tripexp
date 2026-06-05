const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Root route - serve index.html
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Initialize SQLite Database
const db = new sqlite3.Database('/app/data.db', (err) => {
  if (err) {
    console.error('Database connection error:', err);
  } else {
    console.log('Connected to SQLite database');
    initializeDatabase();
  }
});

function initializeDatabase() {
  db.serialize(() => {
    db.run(`
      CREATE TABLE IF NOT EXISTS trips (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS members (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (trip_id) REFERENCES trips(id)
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_id INTEGER NOT NULL,
        amount REAL NOT NULL,
        category TEXT NOT NULL,
        description TEXT,
        paid_by TEXT NOT NULL,
        expense_date DATE,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (trip_id) REFERENCES trips(id)
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS expense_split (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        expense_id INTEGER NOT NULL,
        member_name TEXT NOT NULL,
        FOREIGN KEY (expense_id) REFERENCES expenses(id)
      )
    `);
  });
}

// ============= TRIP ENDPOINTS =============

app.get('/api/trips', (req, res) => {
  db.all('SELECT * FROM trips ORDER BY created_at DESC', [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows);
  });
});

app.post('/api/trips', (req, res) => {
  const { name, description } = req.body;
  db.run(
    'INSERT INTO trips (name, description) VALUES (?, ?)',
    [name, description],
    function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ id: this.lastID, name, description });
    }
  );
});

app.get('/api/trips/:id', (req, res) => {
  const tripId = req.params.id;
  
  db.get('SELECT * FROM trips WHERE id = ?', [tripId], (err, trip) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }

    db.all('SELECT * FROM members WHERE trip_id = ?', [tripId], (err, members) => {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }

      db.all('SELECT * FROM expenses WHERE trip_id = ? ORDER BY created_at DESC', [tripId], (err, expenses) => {
        if (err) {
          res.status(500).json({ error: err.message });
          return;
        }

        const expenseIds = expenses.map(e => e.id);
        if (expenseIds.length > 0) {
          const placeholders = expenseIds.map(() => '?').join(',');
          db.all(
            `SELECT * FROM expense_split WHERE expense_id IN (${placeholders})`,
            expenseIds,
            (err, splits) => {
              if (err) {
                res.status(500).json({ error: err.message });
                return;
              }

              const enrichedExpenses = expenses.map(exp => ({
                ...exp,
                splitAmong: splits.filter(s => s.expense_id === exp.id).map(s => s.member_name)
              }));

              res.json({
                trip,
                members: members.map(m => m.name),
                expenses: enrichedExpenses
              });
            }
          );
        } else {
          res.json({
            trip,
            members: members.map(m => m.name),
            expenses: []
          });
        }
      });
    });
  });
});

// ============= MEMBER ENDPOINTS =============

app.post('/api/trips/:tripId/members', (req, res) => {
  const { name } = req.body;
  const tripId = req.params.tripId;

  db.run(
    'INSERT INTO members (trip_id, name) VALUES (?, ?)',
    [tripId, name],
    function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ id: this.lastID, name });
    }
  );
});

app.delete('/api/members/:id', (req, res) => {
  const memberId = req.params.id;
  
  db.run('DELETE FROM members WHERE id = ?', [memberId], function(err) {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ success: true });
  });
});

// ============= EXPENSE ENDPOINTS =============

app.post('/api/trips/:tripId/expenses', (req, res) => {
  const { amount, category, description, paid_by, split_among, expense_date } = req.body;
  const tripId = req.params.tripId;

  db.run(
    'INSERT INTO expenses (trip_id, amount, category, description, paid_by, expense_date) VALUES (?, ?, ?, ?, ?, ?)',
    [tripId, amount, category, description, paid_by, expense_date || new Date().toISOString().split('T')[0]],
    function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }

      const expenseId = this.lastID;
      const stmt = db.prepare('INSERT INTO expense_split (expense_id, member_name) VALUES (?, ?)');
      
      split_among.forEach(member => {
        stmt.run([expenseId, member]);
      });
      
      stmt.finalize((err) => {
        if (err) {
          res.status(500).json({ error: err.message });
          return;
        }
        res.json({ 
          id: expenseId, 
          amount, 
          category, 
          description, 
          paid_by, 
          split_among 
        });
      });
    }
  );
});

app.delete('/api/expenses/:id', (req, res) => {
  const expenseId = req.params.id;

  db.run('DELETE FROM expense_split WHERE expense_id = ?', [expenseId], (err) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }

    db.run('DELETE FROM expenses WHERE id = ?', [expenseId], function(err) {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      res.json({ success: true });
    });
  });
});

// Fallback route for SPA
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ============= SERVER START =============

app.listen(PORT, () => {
  console.log(`\n🎉 Trip Expense Tracker Server Started!`);
  console.log(`📍 Server running at: http://localhost:${PORT}`);
  console.log(`\nOpen this URL in your browser to access the app.`);
});

process.on('SIGINT', () => {
  db.close(() => {
    console.log('Database connection closed');
    process.exit(0);
  });
});
