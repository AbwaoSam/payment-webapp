const { createClient } = require('@supabase/supabase-js');

// Initialize Supabase
const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_KEY
);

exports.handler = async (event) => {
    // Only accept POST requests
    if (event.httpMethod !== 'POST') {
        return {
            statusCode: 405,
            body: 'Method not allowed'
        };
    }

    try {
        // Parse M-Pesa callback data
        const callbackData = JSON.parse(event.body);
        console.log('📞 M-Pesa callback received:', JSON.stringify(callbackData, null, 2));

        const stkCallback = callbackData.Body?.stkCallback;
        
        if (!stkCallback) {
            console.log('⚠️ No stkCallback in payload');
            return { statusCode: 200, body: 'OK' };
        }

        const { 
            CheckoutRequestID, 
            ResultCode, 
            ResultDesc, 
            CallbackMetadata 
        } = stkCallback;

        console.log(`🔍 Processing callback for CheckoutID: ${CheckoutRequestID}`);
        console.log(`📊 ResultCode: ${ResultCode} - ${ResultDesc}`);

        // Find the payment request
        const { data: payment, error: findError } = await supabase
            .from('payment_requests')
            .select('id, user_id, amount')
            .eq('checkout_request_id', CheckoutRequestID)
            .single();

        if (findError || !payment) {
            console.log(`⚠️ Payment request not found for: ${CheckoutRequestID}`);
            return { statusCode: 200, body: 'OK' };
        }

        console.log(`✅ Found payment request: ${payment.id} for user ${payment.user_id}`);

        if (ResultCode === 0) {
            // Payment successful
            let receiptNumber = '';
            let amount = 0;

            if (CallbackMetadata?.Item) {
                CallbackMetadata.Item.forEach(item => {
                    if (item.Name === 'MpesaReceiptNumber') {
                        receiptNumber = item.Value;
                        console.log(`🧾 Receipt: ${receiptNumber}`);
                    }
                    if (item.Name === 'Amount') {
                        amount = item.Value;
                        console.log(`💰 Amount: ${amount}`);
                    }
                });
            }

            // Update payment request status
            const { error: updateError } = await supabase
                .from('payment_requests')
                .update({
                    status: 'completed',
                    mpesa_receipt_number: receiptNumber,
                    completed_at: new Date().toISOString()
                })
                .eq('id', payment.id);

            if (updateError) {
                console.error('Failed to update payment:', updateError);
            }

            // Update user's total paid
            const { data: user, error: userError } = await supabase
                .from('users')
                .select('total_paid')
                .eq('id', payment.user_id)
                .single();

            if (!userError && user) {
                const newTotal = (user.total_paid || 0) + (amount || payment.amount);
                
                const { error: updateUserError } = await supabase
                    .from('users')
                    .update({
                        total_paid: newTotal,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', payment.user_id);

                if (updateUserError) {
                    console.error('Failed to update user total:', updateUserError);
                } else {
                    console.log(`✅ User total updated: KES ${newTotal}`);
                }
            }

            // Record transaction
            const { error: txError } = await supabase
                .from('transactions')
                .insert({
                    user_id: payment.user_id,
                    payment_request_id: payment.id,
                    amount: amount || payment.amount,
                    receipt_number: receiptNumber,
                    status: 'completed'
                });

            if (txError) {
                console.error('Failed to record transaction:', txError);
            }

            console.log(`✅✅✅ PAYMENT COMPLETED: ${receiptNumber}`);

        } else {
            // Payment failed
            console.log(`❌ Payment failed: ${ResultDesc}`);

            // Update payment request status
            const { error: updateError } = await supabase
                .from('payment_requests')
                .update({
                    status: 'failed'
                })
                .eq('id', payment.id);

            if (updateError) {
                console.error('Failed to update payment status:', updateError);
            }

            // Record failed transaction
            const { error: txError } = await supabase
                .from('transactions')
                .insert({
                    user_id: payment.user_id,
                    payment_request_id: payment.id,
                    amount: payment.amount,
                    status: 'failed'
                });

            if (txError) {
                console.error('Failed to record failed transaction:', txError);
            }
        }

        // Always return 200 to M-Pesa
        return {
            statusCode: 200,
            body: 'OK'
        };

    } catch (error) {
        console.error('❌ Callback processing error:', error.message);
        // Always return 200 to M-Pesa
        return {
            statusCode: 200,
            body: 'OK'
        };
    }
};