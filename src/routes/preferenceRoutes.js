const express = require('express');
const router = express.Router();
const preferenceService = require('../services/preferenceService');
const authWhitelistService = require('../services/authWhitelistService');
const requireOwner = authWhitelistService.requireOwnerApiMiddleware();

// Get traveler & family preferences (sensitive private fields masked unless owner authorized)
router.get('/', (req, res) => {
  if (!authWhitelistService.isAuthorizedAdminRequest(req)) {
    return res.json({
      success: true,
      restricted: true,
      preferences: {
        travelers: [],
        hotelPreferences: preferenceService.getAllPreferences()?.hotelPreferences || {}
      }
    });
  }
  const prefs = preferenceService.getAllPreferences();
  res.json({ success: true, preferences: prefs });
});

// Update primary traveler
router.put('/primary', requireOwner, (req, res) => {
  const updated = preferenceService.updatePrimaryPreferences(req.body);
  res.json({ success: true, primaryTraveler: updated });
});

// Add family member
router.post('/family', requireOwner, (req, res) => {
  const newMember = preferenceService.addFamilyMember(req.body);
  res.json({ success: true, familyMember: newMember });
});

// Get formatted concierge memory context block
router.get('/context', requireOwner, (req, res) => {
  const context = preferenceService.getConciergeMemoryContext();
  res.json({ success: true, context });
});

module.exports = router;
