// Complete Node.js USSD Banking System with Fixed Floating-Point Arithmetic
const express = require('express');
const bodyParser = require('body-parser');
const mysql = require('mysql2/promise');
const app = express();

// --- Database Connection ---
const pool = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: '1234',
    database: 'ussd_banking',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

// Test DB connection
(async () => {
    try {
        const connection = await pool.getConnection();
        console.log('Database connected successfully!');
        connection.release();
    } catch (err) {
        console.error('Failed to connect to the database:', err.message);
        process.exit(1);
    }
})();

// --- Express Middleware ---
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: false }));

// --- Helper Functions ---
async function getUserByPhone(phoneNumber) {
    const [rows] = await pool.execute(
        'SELECT u.*, a.account_number, a.balance, a.status, a.id as account_id FROM users u LEFT JOIN accounts a ON u.id = a.user_id WHERE u.phone_number = ?',
        [phoneNumber]
    );
    return rows[0];
}

async function createTransaction(accountId, type, amount, recipientAccount = null, description = null) {
    await pool.execute(
        'INSERT INTO transactions (account_id, transaction_type, amount, recipient_account, description) VALUES (?, ?, ?, ?, ?)',
        [accountId, type, amount, recipientAccount, description]
    );
}

async function updateBalance(accountId, newBalance) {
    const [result] = await pool.execute(
        'UPDATE accounts SET balance = ? WHERE id = ?',
        [newBalance, accountId]
    );
    console.log(`Updated account ID ${accountId}. Rows affected: ${result.affectedRows}`);
}

// --- USSD Endpoint ---
app.post('/ussd', async (req, res) => {
    const { sessionId, serviceCode, phoneNumber, text } = req.body;

    let response = '';
    const userInput = text || '';
    const inputs = userInput.split('*');

    try {
        const user = await getUserByPhone(phoneNumber);

        if (!user) {
            response = 'END Samahani, namba yako haijasajiliwa. Tafadhali wasiliana na huduma kwa wateja.';
        } else if (user.status === 'suspended') {
            response = 'END Akaunti yako imesitishwa. Tafadhali wasiliana na huduma kwa wateja.';
        } else if (user.status === 'pending') {
            response = 'END Akaunti yako bado inasubiri uthibitishaji. Tafadhali subiri.';
        } else {
            // Ensure balance is numeric
            user.balance = parseFloat(user.balance);

            // --- Main Menu ---
            if (userInput === '') {
                response = `CON Karibu ${user.full_name}
1. Angalia salio
2. Weka pesa
3. Tuma pesa
4. Historia ya miamala
5. Ongeza maoni
6. Angalia namba ya akaunti`;
            }

            // Check balance
            else if (userInput === '1') {
                response = `END Salio lako ni: TZS ${user.balance.toLocaleString()}`;
            }

            // Deposit money
            else if (userInput === '2') {
                response = `CON Weka kiasi cha kuweka:`;
            } 
            else if (inputs[0] === '2' && inputs.length === 2) {
                const amount = parseFloat(inputs[1]);
                if (isNaN(amount) || amount <= 0) {
                    response = 'END Kiasi siyo sahihi.';
                } else if (!user.account_id) {
                    response = 'END Hakuna akaunti iliyounganishwa na namba yako. Tafadhali wasiliana na huduma kwa wateja.';
                } else {
                    const newBalance = Math.round((user.balance + amount) * 100) / 100;
                    await updateBalance(user.account_id, newBalance);
                    await createTransaction(user.account_id, 'deposit', amount, null, 'Airtel Money Deposit');
                    response = `END Umeweka TZS ${amount.toLocaleString()} kwa mafanikio. Salio jipya: TZS ${newBalance.toLocaleString()}`;
                }
            }

            // Transfer money
            else if (userInput === '3') {
                response = `CON Weka namba ya akaunti ya mpokeaji:`;
            }
            else if (inputs[0] === '3' && inputs.length === 2) {
                const recipientAccount = inputs[1];
                const [recipientRows] = await pool.execute(
                    'SELECT * FROM accounts WHERE account_number = ?',
                    [recipientAccount]
                );
                response = recipientRows.length === 0 ? 'END Namba ya akaunti haipo.' : 'CON Weka kiasi cha kutuma:';
            }
            else if (inputs[0] === '3' && inputs.length === 3) {
                const recipientAccount = inputs[1];
                const amount = parseFloat(inputs[2]);

                if (isNaN(amount) || amount <= 0) {
                    response = 'END Kiasi siyo sahihi.';
                } else if (amount > user.balance) {
                    response = 'END Salio halitoshi.';
                } else {
                    const [recipientRows] = await pool.execute(
                        'SELECT * FROM accounts WHERE account_number = ?',
                        [recipientAccount]
                    );

                    if (recipientRows.length === 0) {
                        response = 'END Namba ya akaunti haipo.';
                    } else {
                        const recipient = recipientRows[0];
                        const newSenderBalance = Math.round((user.balance - amount) * 100) / 100;
                        const newRecipientBalance = Math.round((parseFloat(recipient.balance) + amount) * 100) / 100;

                        await updateBalance(user.account_id, newSenderBalance);
                        await updateBalance(recipient.id, newRecipientBalance);

                        await createTransaction(user.account_id, 'transfer', amount, recipientAccount, `Transfer to ${recipientAccount}`);
                        await createTransaction(recipient.id, 'deposit', amount, user.account_number, `Transfer from ${user.account_number}`);

                        response = `END Umeweka TZS ${amount.toLocaleString()} kwa akaunti ${recipientAccount}. Salio jipya: TZS ${newSenderBalance.toLocaleString()}`;
                    }
                }
            }

            // Transaction history
            else if (userInput === '4') {
                const [transactions] = await pool.execute(
                    'SELECT * FROM transactions WHERE account_id = ? ORDER BY created_at DESC LIMIT 5',
                    [user.account_id]
                );

                if (transactions.length === 0) {
                    response = 'END Hakuna miamala yoyote.';
                } else {
                    let history = 'END Historia ya miamala:\n';
                    transactions.forEach(tx => {
                        history += `${tx.transaction_type}: TZS ${parseFloat(tx.amount).toLocaleString()} - ${tx.created_at}\n`;
                    });
                    response = history;
                }
            }

            // Add comments
            else if (userInput === '5') {
                response = `CON Andika maoni yako:`;
            }
            else if (inputs[0] === '5' && inputs.length === 2) {
                const comment = inputs[1];
                await pool.execute('INSERT INTO comments (user_id, comment) VALUES (?, ?)', [user.id, comment]);
                response = 'END Asante kwa maoni yako.';
            }

            // Check account number
            else if (userInput === '6') {
                response = `END Namba yako ya akaunti ni: ${user.account_number}`;
            }

            else {
                response = 'END Chaguo lisilo sahihi.';
            }
        }

    } catch (error) {
        console.error('USSD Error:', error);
        response = 'END Kuna hitilafu. Tafadhali jaribu tena.';
    }

    res.set('Content-Type', 'text/plain');
    res.send(response);
});

// Health check
app.get('/health', (req, res) => {
    res.json({ status: 'OK', message: 'USSD Banking System is running' });
});

// Start server
const PORT = process.env.PORT || 8000;
app.listen(PORT, () => {
    console.log(`USSD Banking System listening on port ${PORT}`);
    console.log(`Health check: http://localhost:${PORT}`);
});

