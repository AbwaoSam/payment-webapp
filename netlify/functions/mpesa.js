const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');

// Initialize Supabase
const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_KEY
);

// M-Pesa Credentials
const CONSUMER_KEY = process.env.MPESA_CONSUMER_KEY;
const CONSUMER_SECRET = process.env.MPESA_CONSUMER_SECRET;
const PASSKEY = process.env.MPESA_PASSKEY;
const SHORTCODE = process.env.MPESA_SHORTCODE;
const CALLBACK_URL = process.env.MPESA_CALLBACK_URL;

exports.handler = async (event) => {
    // Only accept POST requests
    if (event.httpMethod !== 'POST') {
        return {
            statusCode: 405,
            body: JSON.stringify({ error: 'Method not allowed' })
        };
    }

    try {
        // Parse request body
        const { phoneNumber, amount, userId } = JSON.parse(event.body);

        // Validate inputs
        if (!phoneNumber || !amount || !userId) {
            return {
                statusCode: 400,
                body: JSON.stringify({ 
                    success: false, 
                    error: 'Missing required fields: phoneNumber, amount, or userId' 
                })
            };
        }

        // Validate amount
        if (amount <= 0 || isNaN(amount)) {
            return {
                statusCode: 400,
                body: JSON.stringify({ 
                    success: false, 
                    error: 'Amount must be a positive number' 
                })
            };
        }

        console.log(`💰 Processing payment request for user ${userId}: KES ${amount}`);

        // Step 1: Get M-Pesa access token
        const auth = Buffer.from(`${CONSUMER_KEY}:${CONSUMER_SECRET}`).toString('base64');
        
        let tokenResponse;
        try {
            tokenResponse = await axios.get(
                'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials',
                { 
                    headers: { 
                        Authorization: `Basic ${auth}`,
                        'Content-Type': 'application/json'
                    },
                    timeout: 10000
                }
            );
        } catch (error) {
            console.error('Token error:', error.response?.data || error.message);
            return {
                statusCode: 500,
                body: JSON.stringify({ 
                    success: false, 
                    error: 'Failed to authenticate with M-Pesa' 
                })
            };
        }

        const token = tokenResponse.data.access_token;
        console.log('✅ Access token obtained');

        // Step 2: Generate timestamp and password
        const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, -3);
        const passwordString = `${SHORTCODE}${PASSKEY}${timestamp}`;
        const password = Buffer.from(passwordString).toString('base64');

        // Step 3: Format phone number
        let formattedPhone = phoneNumber.toString();
        if (formattedPhone.startsWith('0')) {
            formattedPhone = '254' + formattedPhone.substring(1);
        } else if (formattedPhone.startsWith('+')) {
            formattedPhone = formattedPhone.substring(1);
        }

        console.log(`📱 Sending STK Push to: ${formattedPhone}`);

        // Step 4: Prepare STK Push payload
        const payload = {
            BusinessShortCode: SHORTCODE,
            Password: password,
            Timestamp: timestamp,
            TransactionType: 'CustomerPayBillOnline',
            Amount: Math.round(amount),
            PartyA: formattedPhone,
            PartyB: SHORTCODE,
            PhoneNumber: formattedPhone,
            CallBackURL: CALLBACK_URL,
            AccountReference: `PAY-${userId.slice(0, 8)}`,
            TransactionDesc: 'Group Contribution'
        };

        // Step 5: Send STK Push
        let stkResponse;
        try {
            stkResponse = await axios.post(
                'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest',
                payload,
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'application/json'
                    },
                    timeout: 15000
                }
            );
        } catch (error) {
            console.error('STK Push error:', error.response?.data || error.message);
            return {
                statusCode: 500,
                body: JSON.stringify({ 
                    success: false, 
                    error: error.response?.data?.errorMessage || 'Failed to send STK Push' 
                })
            };
        }

        const checkoutRequestID = stkResponse.data.CheckoutRequestID;
        console.log(`✅ STK Push sent! Checkout ID: ${checkoutRequestID}`);

        // Step 6: Save payment request to database
        const { error: dbError } = await supabase
            .from('payment_requests')
            .insert({
                user_id: userId,
                amount: amount,
                checkout_request_id: checkoutRequestID,
                status: 'pending'
            });

        if (dbError) {
            console.error('Database error:', dbError);
            // Don't fail the request - payment was initiated, just log the error
        }

        // Step 7: Return success response
        return {
            statusCode: 200,
            body: JSON.stringify({
                success: true,
                message: 'STK Push sent successfully',
                checkoutRequestID: checkoutRequestID
            })
        };

    } catch (error) {
        console.error('Unexpected error:', error.message);
        return {
            statusCode: 500,
            body: JSON.stringify({
                success: false,
                error: 'Internal server error'
            })
        };
    }
};