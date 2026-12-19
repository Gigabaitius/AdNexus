class EventBus {
    static async emit(event, data) { }
    static async on(event, handler) { }
    
    // События системы
    static EVENTS = {
        CAMPAIGN_CREATED: 'campaign.created',
        PLATFORM_VERIFIED: 'platform.verified',
        TAGS_UPDATED: 'tags.updated',
        BOOKING_CONFIRMED: 'booking.confirmed'
    };
}   