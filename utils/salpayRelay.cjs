'use strict';

// Older desktop shells require this module in signed updates. Reject all
// legacy orders and proofs locally without contacting the merchant.
module.exports = (req, res) => {
    res.set('Cache-Control', 'no-store').status(410).json({
        ok: false,
        error: 'SalPay has been discontinued. Do not send a payment for this request.',
    });
};
