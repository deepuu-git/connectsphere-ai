import { polarClient } from "@/lib/polar";

export const getActiveSubscription = async (user: { id: string; email: string }) => {
  try {
    const state = await polarClient.customers.getStateExternal({
      externalId: user.id,
    });
    if (state.activeSubscriptions[0]) return state.activeSubscriptions[0];
  } catch {
    // customer nahi mila, email se try karenge
  }

  try {
    const list = await polarClient.customers.list({ email: user.email });
    const customer = list.result.items[0];
    if (!customer) return null;

    const state = await polarClient.customers.getState({ id: customer.id });
    return state.activeSubscriptions[0] ?? null;
  } catch {
    return null;
  }
};

export const getPolarCustomerId = async (user: { id: string; email: string }) => {
  try {
    const state = await polarClient.customers.getStateExternal({
      externalId: user.id,
    });
    return state.id;
  } catch {
    // email se try karenge
  }

  try {
    const list = await polarClient.customers.list({ email: user.email });
    return list.result.items[0]?.id ?? null;
  } catch {
    return null;
  }
};