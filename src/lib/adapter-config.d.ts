// This file extends the AdapterConfig type from "@iobroker/types"
declare global {
    namespace ioBroker {
        interface AdapterConfig {
            /** Installation id from the address of the VRM page */
            idSite: string;
            /** Access token (encryptedNative + protectedNative) */
            token: string;
            /** Poll interval in minutes (2-60) */
            interval: number;
            /** Offline when the newest value is older than this (minutes) */
            offlineAfter: number;
            /** Switching the inverter/charger is allowed */
            controlEnabled: boolean;
            /** Messages on/off */
            notifyEnabled: boolean;
            /** Messenger instance, e.g. telegram.0 */
            notifyInstance: string;
            /** Receivers, separated by commas */
            notifyUsers: string;
            /** Battery at 20 % */
            notifyLow: boolean;
            /** Battery at 10 % */
            notifyCritical: boolean;
            /** No contact with a low battery */
            notifyContact: boolean;
        }
    }
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
