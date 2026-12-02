// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/**
 * @title AevumPayEscrow
 * @notice End-to-end gasless tUSD8 Invoice, Confirmation-of-Payee (CoP), and
 *         Milestone Escrow protocol engineered specifically for QDay Aevum Testnet (Chain ID 44005).
 *
 * Key Aevum-native design choices:
 *   - Compiled with EVM version "shanghai" (no Cancun MCOPY/TSTORE opcodes).
 *   - Native EIP-3009 (receiveWithAuthorization) integration for tUSD8
 *     (0x456569838f1d43009A91ebA4263147Afd7233483, 6 decimals, domain "tUSD8" v"2")
 *     so payers can settle invoices or fund escrows with $0 tQDAY gas via a relayer.
 *   - On-chain Confirmation of Payee (CoP) handle registry to prevent misdirected transfers.
 *   - Strict safety controls: reentrancy guard, deadline expiry refunds, and arbiter dispute resolution.
 */

interface ITUSD8 {
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function balanceOf(address account) external view returns (uint256);

    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

contract AevumPayEscrow {
    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------
    error ReentrancyBlocked();
    error InvalidAddress();
    error InvalidAmount();
    error InvalidHandle();
    error HandleTaken();
    error InvoiceNotFound();
    error InvoiceAlreadySettled();
    error InvoiceExpired();
    error EscrowNotFound();
    error Unauthorized();
    error InvalidState();
    error DeadlineNotReached();
    error InvalidMilestones();
    error TransferFailed();

    // -------------------------------------------------------------------------
    // Types & Storage
    // -------------------------------------------------------------------------
    ITUSD8 public immutable tusd8;
    uint256 private _locked = 1;

    // EIP-3009 ReceiveWithAuthorization signature payload
    struct Eip3009Auth {
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    // 1) Confirmation of Payee (CoP) Registry
    struct PayeeProfile {
        address wallet;
        string displayName;
        string category;
        bool active;
        uint64 registeredAt;
    }

    mapping(bytes32 => PayeeProfile) public payeeByHandleHash;
    mapping(address => string) public handleOf;

    // 2) Direct / Gasless Invoices
    enum InvoiceStatus { Open, Paid, Cancelled }

    struct Invoice {
        uint256 id;
        address merchant;
        address payer;          // address(0) = open to any payer
        uint256 amount;         // 6 decimals (tUSD8)
        uint64 dueAt;
        InvoiceStatus status;
        string memo;
    }

    uint256 public nextInvoiceId = 1;
    mapping(uint256 => Invoice) public invoices;

    // 3) Milestone Escrows
    enum EscrowStatus { Funded, Completed, Refunded, Disputed, Resolved }

    struct Milestone {
        uint256 amount;
        string title;
        bool released;
    }

    struct Escrow {
        uint256 id;
        address payer;
        address payee;
        address arbiter;        // optional neutral arbiter for disputes
        uint256 totalAmount;
        uint256 releasedAmount;
        uint64 deadline;
        EscrowStatus status;
        string title;
    }

    uint256 public nextEscrowId = 1;
    mapping(uint256 => Escrow) public escrows;
    mapping(uint256 => Milestone[]) private _escrowMilestones;

    // -------------------------------------------------------------------------
    // Events (indexed for chunked <=1000-block eth_getLogs queries on Aevum)
    // -------------------------------------------------------------------------
    event PayeeRegistered(bytes32 indexed handleHash, address indexed wallet, string handle, string displayName);
    event InvoiceCreated(uint256 indexed invoiceId, address indexed merchant, uint256 amount, uint64 dueAt, string memo);
    event InvoicePaid(uint256 indexed invoiceId, address indexed payer, address indexed merchant, uint256 amount, bool gasless);
    event InvoiceCancelled(uint256 indexed invoiceId, address indexed merchant);

    event EscrowCreated(
        uint256 indexed escrowId,
        address indexed payer,
        address indexed payee,
        address arbiter,
        uint256 totalAmount,
        uint64 deadline,
        bool gasless,
        string title
    );
    event MilestoneReleased(uint256 indexed escrowId, uint256 indexed milestoneIndex, address indexed payee, uint256 amount);
    event EscrowRefunded(uint256 indexed escrowId, address indexed payer, uint256 refundedAmount);
    event EscrowDisputed(uint256 indexed escrowId, address indexed raisedBy, string reason);
    event EscrowResolved(uint256 indexed escrowId, address indexed arbiter, uint256 payeePayout, uint256 payerRefund);

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrancyBlocked();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address _tusd8) {
        if (_tusd8 == address(0)) revert InvalidAddress();
        tusd8 = ITUSD8(_tusd8);
    }

    // =========================================================================
    // 1. Confirmation of Payee (CoP)
    // =========================================================================
    function registerPayee(
        string calldata handle,
        string calldata displayName,
        string calldata category
    ) external {
        bytes memory hb = bytes(handle);
        if (hb.length < 3 || hb.length > 32) revert InvalidHandle();
        bytes32 h = keccak256(abi.encodePacked(handle));
        PayeeProfile storage existing = payeeByHandleHash[h];
        if (existing.active && existing.wallet != msg.sender) revert HandleTaken();

        payeeByHandleHash[h] = PayeeProfile({
            wallet: msg.sender,
            displayName: displayName,
            category: category,
            active: true,
            registeredAt: uint64(block.timestamp)
        });
        handleOf[msg.sender] = handle;

        emit PayeeRegistered(h, msg.sender, handle, displayName);
    }

    function resolvePayee(string calldata handle) external view returns (PayeeProfile memory) {
        return payeeByHandleHash[keccak256(abi.encodePacked(handle))];
    }

    // =========================================================================
    // 2. Direct & Gasless EIP-3009 Invoices
    // =========================================================================
    function createInvoice(
        address expectedPayer,
        uint256 amount,
        uint64 dueAt,
        string calldata memo
    ) external returns (uint256 invoiceId) {
        if (amount == 0) revert InvalidAmount();
        if (dueAt != 0 && dueAt <= block.timestamp) revert InvoiceExpired();

        invoiceId = nextInvoiceId++;
        invoices[invoiceId] = Invoice({
            id: invoiceId,
            merchant: msg.sender,
            payer: expectedPayer,
            amount: amount,
            dueAt: dueAt,
            status: InvoiceStatus.Open,
            memo: memo
        });

        emit InvoiceCreated(invoiceId, msg.sender, amount, dueAt, memo);
    }

    function cancelInvoice(uint256 invoiceId) external {
        Invoice storage inv = invoices[invoiceId];
        if (inv.id == 0) revert InvoiceNotFound();
        if (inv.merchant != msg.sender) revert Unauthorized();
        if (inv.status != InvoiceStatus.Open) revert InvoiceAlreadySettled();

        inv.status = InvoiceStatus.Cancelled;
        emit InvoiceCancelled(invoiceId, msg.sender);
    }

    /// @notice Standard ERC-20 transferFrom payment (payer pays tQDAY gas)
    function payInvoice(uint256 invoiceId) external nonReentrant {
        Invoice storage inv = invoices[invoiceId];
        _validateOpenInvoice(inv, msg.sender);

        inv.status = InvoiceStatus.Paid;
        inv.payer = msg.sender;

        if (!tusd8.transferFrom(msg.sender, inv.merchant, inv.amount)) revert TransferFailed();
        emit InvoicePaid(invoiceId, msg.sender, inv.merchant, inv.amount, false);
    }

    /// @notice Gasless EIP-3009 payment — relayer pays tQDAY gas, payer signs offline EIP-712 message
    function payInvoiceWithAuthorization(
        uint256 invoiceId,
        address payer,
        Eip3009Auth calldata auth
    ) external nonReentrant {
        Invoice storage inv = invoices[invoiceId];
        _validateOpenInvoice(inv, payer);

        inv.status = InvoiceStatus.Paid;
        inv.payer = payer;

        // Pull tUSD8 directly into this contract via EIP-3009 authorization, then forward to merchant
        tusd8.receiveWithAuthorization(
            payer,
            address(this),
            inv.amount,
            auth.validAfter,
            auth.validBefore,
            auth.nonce,
            auth.v,
            auth.r,
            auth.s
        );
        if (!tusd8.transfer(inv.merchant, inv.amount)) revert TransferFailed();

        emit InvoicePaid(invoiceId, payer, inv.merchant, inv.amount, true);
    }

    function _validateOpenInvoice(Invoice storage inv, address payer) internal view {
        if (inv.id == 0) revert InvoiceNotFound();
        if (inv.status != InvoiceStatus.Open) revert InvoiceAlreadySettled();
        if (inv.dueAt != 0 && block.timestamp > inv.dueAt) revert InvoiceExpired();
        if (inv.payer != address(0) && inv.payer != payer) revert Unauthorized();
    }

    // =========================================================================
    // 3. Milestone Escrow (Standard + Gasless EIP-3009 Funding)
    // =========================================================================
    function createEscrow(
        address payee,
        address arbiter,
        uint64 deadline,
        string calldata title,
        uint256[] calldata milestoneAmounts,
        string[] calldata milestoneTitles
    ) external nonReentrant returns (uint256 escrowId) {
        uint256 total = _validateAndCalcMilestones(payee, deadline, milestoneAmounts, milestoneTitles);
        escrowId = _storeEscrow(msg.sender, payee, arbiter, total, deadline, title, milestoneAmounts, milestoneTitles, false);

        if (!tusd8.transferFrom(msg.sender, address(this), total)) revert TransferFailed();
    }

    /// @notice Gasless EIP-3009 milestone escrow funding via relayer ($0 tQDAY needed by payer)
    function createEscrowWithAuthorization(
        address payer,
        address payee,
        address arbiter,
        uint64 deadline,
        string calldata title,
        uint256[] calldata milestoneAmounts,
        string[] calldata milestoneTitles,
        Eip3009Auth calldata auth
    ) external nonReentrant returns (uint256 escrowId) {
        if (payer == address(0)) revert InvalidAddress();
        uint256 total = _validateAndCalcMilestones(payee, deadline, milestoneAmounts, milestoneTitles);
        _receiveAuth(payer, total, auth);
        escrowId = _storeEscrow(payer, payee, arbiter, total, deadline, title, milestoneAmounts, milestoneTitles, true);
    }

    function _receiveAuth(address payer, uint256 amount, Eip3009Auth calldata auth) internal {
        tusd8.receiveWithAuthorization(
            payer,
            address(this),
            amount,
            auth.validAfter,
            auth.validBefore,
            auth.nonce,
            auth.v,
            auth.r,
            auth.s
        );
    }

    function releaseMilestone(uint256 escrowId, uint256 milestoneIndex) external nonReentrant {
        Escrow storage e = escrows[escrowId];
        if (e.id == 0) revert EscrowNotFound();
        if (msg.sender != e.payer) revert Unauthorized();
        if (e.status != EscrowStatus.Funded) revert InvalidState();

        Milestone[] storage list = _escrowMilestones[escrowId];
        if (milestoneIndex >= list.length) revert InvalidMilestones();
        Milestone storage m = list[milestoneIndex];
        if (m.released) revert InvalidState();

        m.released = true;
        e.releasedAmount += m.amount;
        if (e.releasedAmount == e.totalAmount) {
            e.status = EscrowStatus.Completed;
        }

        if (!tusd8.transfer(e.payee, m.amount)) revert TransferFailed();
        emit MilestoneReleased(escrowId, milestoneIndex, e.payee, m.amount);
    }

    /// @notice Safety control: if deadline passes with unreleased funds, payer can reclaim remaining tUSD8
    function refundExpired(uint256 escrowId) external nonReentrant {
        Escrow storage e = escrows[escrowId];
        if (e.id == 0) revert EscrowNotFound();
        if (msg.sender != e.payer) revert Unauthorized();
        if (e.status != EscrowStatus.Funded) revert InvalidState();
        if (block.timestamp < e.deadline) revert DeadlineNotReached();

        uint256 remaining = e.totalAmount - e.releasedAmount;
        e.status = EscrowStatus.Refunded;
        if (remaining > 0) {
            if (!tusd8.transfer(e.payer, remaining)) revert TransferFailed();
        }
        emit EscrowRefunded(escrowId, e.payer, remaining);
    }

    function raiseDispute(uint256 escrowId, string calldata reason) external {
        Escrow storage e = escrows[escrowId];
        if (e.id == 0) revert EscrowNotFound();
        if (e.status != EscrowStatus.Funded) revert InvalidState();
        if (msg.sender != e.payer && msg.sender != e.payee) revert Unauthorized();
        if (e.arbiter == address(0)) revert InvalidAddress();

        e.status = EscrowStatus.Disputed;
        emit EscrowDisputed(escrowId, msg.sender, reason);
    }

    function resolveDispute(uint256 escrowId, uint256 payeePayout) external nonReentrant {
        Escrow storage e = escrows[escrowId];
        if (e.id == 0) revert EscrowNotFound();
        if (e.status != EscrowStatus.Disputed) revert InvalidState();
        if (msg.sender != e.arbiter) revert Unauthorized();

        uint256 remaining = e.totalAmount - e.releasedAmount;
        if (payeePayout > remaining) revert InvalidAmount();
        uint256 payerRefund = remaining - payeePayout;

        e.status = EscrowStatus.Resolved;
        e.releasedAmount = e.totalAmount;

        if (payeePayout > 0 && !tusd8.transfer(e.payee, payeePayout)) revert TransferFailed();
        if (payerRefund > 0 && !tusd8.transfer(e.payer, payerRefund)) revert TransferFailed();

        emit EscrowResolved(escrowId, msg.sender, payeePayout, payerRefund);
    }

    function getMilestones(uint256 escrowId) external view returns (Milestone[] memory) {
        return _escrowMilestones[escrowId];
    }

    function _validateAndCalcMilestones(
        address payee,
        uint64 deadline,
        uint256[] calldata amounts,
        string[] calldata titles
    ) internal view returns (uint256 total) {
        if (payee == address(0)) revert InvalidAddress();
        if (deadline <= block.timestamp) revert InvoiceExpired();
        if (amounts.length == 0 || amounts.length != titles.length || amounts.length > 10) {
            revert InvalidMilestones();
        }
        for (uint256 i = 0; i < amounts.length; i++) {
            if (amounts[i] == 0) revert InvalidAmount();
            total += amounts[i];
        }
    }

    function _storeEscrow(
        address payer,
        address payee,
        address arbiter,
        uint256 total,
        uint64 deadline,
        string calldata title,
        uint256[] calldata amounts,
        string[] calldata titles,
        bool gasless
    ) internal returns (uint256 escrowId) {
        escrowId = nextEscrowId++;
        escrows[escrowId] = Escrow({
            id: escrowId,
            payer: payer,
            payee: payee,
            arbiter: arbiter,
            totalAmount: total,
            releasedAmount: 0,
            deadline: deadline,
            status: EscrowStatus.Funded,
            title: title
        });
        for (uint256 i = 0; i < amounts.length; i++) {
            _escrowMilestones[escrowId].push(Milestone({amount: amounts[i], title: titles[i], released: false}));
        }
        emit EscrowCreated(escrowId, payer, payee, arbiter, total, deadline, gasless, title);
    }
}
