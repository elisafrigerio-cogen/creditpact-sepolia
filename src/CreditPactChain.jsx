import React, { useCallback, useEffect, useState } from 'react';
import { BrowserProvider, Contract, Interface, isAddress, keccak256, parseUnits, toUtf8Bytes, formatUnits } from 'ethers';

const CHAIN_ID = 11155111n;
const ACK_WINDOW_SECONDS = 7 * 86400;
const MONTH_SECONDS = 30 * 86400;
const MAX_MONTHS = 60;
const CHAIN_HEX = '0xaa36a7';
const RPC = 'https://rpc.sepolia.ethpandaops.io';
const tokenAbi = [
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function mint(address,uint256)',
  'function owner() view returns (address)'
];
const factoryAbi = [
  'function admin() view returns (address)',
  'function authorizedSponsors(address) view returns (bool)',
  'function isVault(address) view returns (bool)',
  'function vaultsOfParticipant(address) view returns (address[])',
  'function createChallenge((address participant,uint256 target,uint256 durationSeconds,uint256 minimumHoldingSeconds,uint256 periodSeconds,uint256 minimumPeriodContribution,uint256 minimumDepositPeriods,bytes32 termsHash)) returns (address)',
  'event ChallengeCreated(address indexed vault,address indexed participant,address indexed sponsor,bytes32 termsHash)'
];
const vaultAbi = [
  'function participant() view returns (address)',
  'function principal() view returns (uint256)',
  'function target() view returns (uint256)',
  'function outcome() view returns (uint8)',
  'function deadline() view returns (uint256)',
  'function startedAt() view returns (uint256)',
  'function qualifiedDepositPeriods() view returns (uint256)',
  'function minimumDepositPeriods() view returns (uint256)',
  'function termsHash() view returns (bytes32)',
  'function withdrawableNow() view returns (uint256)',
  'function deposit(uint256)', 'function cancelChallenge()',
  'function withdraw(uint256)', 'function finalize()'
];
const registryAbi = [
  'function admin() view returns (address)',
  'function authorizedIssuers(address) view returns (bool)',
  'function attestations(address) view returns (address participant,address vault,address issuer,bytes32 credentialHash,bytes32 termsHash,uint256 issuedAt,uint256 version,bool revoked,bool exists)',
  'function verifyAttestation(address,bytes32) view returns (bool)',
  'function issueAttestation(address,bytes32)'
];
const escrowAbi = [
  'function sponsor() view returns (address)', 'function voucherProvider() view returns (address)',
  'function status() view returns (uint8)', 'function rewardAmount() view returns (uint256)',
  'function claimDeadline() view returns (uint256)', 'function disputed() view returns (bool)',
  'function voucherReceiptHash() view returns (bytes32)',
  'function fundReward()', 'function requestVoucher(bytes32)',
  'function confirmVoucherDelivery(bytes32)', 'function acknowledgeReceipt()',
  'function openDispute()', 'function refundFailedChallenge()',
  'function settleAfterAcknowledgementWindow()',
  'function closeDispute()', 'function rejectDelivery()',
  'function reclaimExpiredReward()', 'function participantDisputeUsed() view returns (bool)',
  'function disputeResolver() view returns (address)',
  'function deliveryConfirmedAt() view returns (uint256)',
  'function escrowBalance() view returns (uint256)'
];
const outcomeNames = ['Active','Completed','Failed','Cancelled'];
const rewardNames = ['Unfunded','Funded','Voucher Requested','Delivery Declared','Settled','Refunded'];
const short = a => a ? `${a.slice(0,7)}...${a.slice(-5)}` : '-';
const pretty = n => Number(formatUnits(n,18)).toLocaleString('en-GB',{maximumFractionDigits:4});
const errorNames = ['Unauthorized','InvalidConfiguration','InvalidStatus','InvalidOutcome','InvalidCredential','InvalidReceipt','ActiveDispute','DisputeAlreadyUsed','ClaimPeriodOver','TooEarly','TransferFailed','Reentrancy','ChallengeClosed','ChallengeActive','NotFinished','ZeroAmount','InsufficientPrincipal'];
const errorInterface = new Interface(errorNames.map(name=>`error ${name}()`));
const explanations = {Unauthorized:'This wallet is not authorized for that action.',InvalidConfiguration:'The selected challenge parameters or contract configuration are invalid.',InvalidStatus:'This action is not available in the current contract state.',InvalidOutcome:'The challenge outcome does not allow this action.',InvalidCredential:'The completion certificate is missing, invalid, or revoked.',InvalidReceipt:'A valid receipt is required.',ActiveDispute:'This reward is currently disputed.',DisputeAlreadyUsed:'This participant has already used the available dispute.',ClaimPeriodOver:'The reward claim deadline has passed.',TooEarly:'The required waiting period has not ended.',TransferFailed:'The token transfer failed.',Reentrancy:'A reentrant call was blocked.',ChallengeClosed:'The challenge is no longer accepting deposits.',ChallengeActive:'Early withdrawals require cancelling the challenge.',NotFinished:'The challenge deadline has not passed.',ZeroAmount:'Enter an amount greater than zero.',InsufficientPrincipal:'The Vault does not hold enough principal.'};
const readableError = e => {
  const data = e?.data || e?.error?.data || e?.info?.error?.data;
  if(typeof data==='string' && data.startsWith('0x')) {try {const parsed=errorInterface.parseError(data); if(parsed) return explanations[parsed.name]||parsed.name;} catch {}}
  const raw=e?.shortMessage||e?.reason||e?.message||String(e);
  for(const [key,val] of Object.entries(explanations)) if(raw.includes(key))return val;
  return raw;
};

export default function CreditPactChain(){
  const [config,setConfig] = useState(null);
  const [account,setAccount] = useState('');
  const [network,setNetwork] = useState('');
  const [walletError,setWalletError] = useState('');
  const [busy,setBusy] = useState('');
  const [message,setMessage] = useState('');
  const [txHash,setTxHash] = useState('');
  const [snapshot,setSnapshot] = useState(null);
  const [vaultInput,setVaultInput] = useState('');
  const [escrowInput,setEscrowInput] = useState('');
  const [amount,setAmount] = useState('100');
  const [participantInput,setParticipantInput] = useState('');
  const [goal,setGoal] = useState('1000');
  const [fastDemo,setFastDemo] = useState(true);
  const [durationMonths,setDurationMonths] = useState(12);
  const [contribution,setContribution] = useState('100');
  const [credential,setCredential] = useState('');
  const [receipt,setReceipt] = useState('');
  const [rewardMap,setRewardMap] = useState({});
  const [credentialLookup,setCredentialLookup] = useState('');

  useEffect(()=>{
    fetch('/deployment.json',{cache:'no-store'}).then(r=>r.json()).then(setConfig).catch(()=>setConfig({}));
    fetch('/rewards.json',{cache:'no-store'}).then(r=>r.json()).then(m=>{ if(m && typeof m==='object'){setRewardMap(m);} }).catch(()=>{});
    if(window.ethereum){
      const refresh=()=>{setAccount('');setSnapshot(null);setNetwork('');};
      window.ethereum.on?.('accountsChanged',refresh);
      window.ethereum.on?.('chainChanged',refresh);
      return ()=>{window.ethereum.removeListener?.('accountsChanged',refresh);window.ethereum.removeListener?.('chainChanged',refresh);};
    }
  },[]);

  const configured = config && isAddress(config.token||'') && isAddress(config.factory||'') && isAddress(config.registry||'');
  const token = r => new Contract(config.token,tokenAbi,r);
  const factory = r => new Contract(config.factory,factoryAbi,r);
  const registry = r => new Contract(config.registry,registryAbi,r);
  const vault = (address,r) => new Contract(address,vaultAbi,r);
  const escrow = (address,r) => new Contract(address,escrowAbi,r);
  const publicReader = () => new BrowserProvider(window.ethereum);

  async function connect(){
    setWalletError('');
    try {
      if(!window.ethereum) throw Error('MetaMask is not installed. Install the extension or use the MetaMask browser.');
      await window.ethereum.request({method:'eth_requestAccounts'});
      let bp=new BrowserProvider(window.ethereum);
      let chain=(await bp.getNetwork()).chainId;
      if(chain!==CHAIN_ID){
        try { await window.ethereum.request({method:'wallet_switchEthereumChain',params:[{chainId:CHAIN_HEX}]}); }
        catch(e){
          if(e?.code!==4902) throw e;
          await window.ethereum.request({method:'wallet_addEthereumChain',params:[{chainId:CHAIN_HEX,chainName:'Ethereum Sepolia',nativeCurrency:{name:'Sepolia Ether',symbol:'ETH',decimals:18},rpcUrls:[RPC],blockExplorerUrls:['https://sepolia.etherscan.io']}]});
        }
        bp=new BrowserProvider(window.ethereum);
        chain=(await bp.getNetwork()).chainId;
      }
      if(chain!==CHAIN_ID) throw Error('Switch MetaMask to Ethereum Sepolia first.');
      const a=await (await bp.getSigner()).getAddress();
      setAccount(a);setNetwork('Ethereum Sepolia');setMessage('Wallet connected on Ethereum Sepolia.');
      await load(a);
    }catch(e){setWalletError(readableError(e));}
  }

  const load = useCallback(async (address=account, selected=vaultInput, esc=escrowInput)=>{
    if(!configured||!isAddress(address||''))return;
    const r=publicReader();
    try{
      if((await r.getNetwork()).chainId!==CHAIN_ID)throw Error('RPC is not connected to Sepolia.');
      for(const [name,addr] of [['token',config.token],['factory',config.factory],['registry',config.registry]]){
        if((await r.getCode(addr))==='0x') throw Error(`The ${name} contract is not deployed on Sepolia. Check deployment.json.`);
      }
      const f=factory(r), t=token(r), reg=registry(r);
      const [balance,operator,vaults,issuer,authorizedSponsor]=await Promise.all([
        t.balanceOf(address),f.admin(),f.vaultsOfParticipant(address),reg.authorizedIssuers(address),f.authorizedSponsors(address)
      ]);
      const activeVault=isAddress(selected)?selected:vaults.length?vaults[vaults.length-1]:'';
      let vdata=null,adata=null,edata=null;
      if(activeVault){
        if(!(await f.isVault(activeVault)))throw Error('The selected Vault was not deployed by the official CreditPact Factory.');
        const v=vault(activeVault,r);
        const [participant,principal,target,outcome,deadline,qual,need,withdrawable]=await Promise.all([
          v.participant(),v.principal(),v.getFunction('target')(),v.outcome(),v.deadline(),v.qualifiedDepositPeriods(),v.minimumDepositPeriods(),v.withdrawableNow()
        ]);
        vdata={address:activeVault,participant,principal:pretty(principal),target:pretty(target),outcome:Number(outcome),deadline:Number(deadline),qual:Number(qual),need:Number(need),withdrawable:pretty(withdrawable)};
        const att=await reg.attestations(activeVault);
        adata={exists:att.exists,revoked:att.revoked,hash:att.credentialHash,valid:att.exists?await reg.verifyAttestation(activeVault,att.credentialHash):false};
      }
      if(isAddress(esc)){
        const e=escrow(esc,r);
        const [sponsor,provider,resolver,status,rewardAmount,claimDeadline,disputed,receiptHash,deliveryConfirmedAt,participantDisputeUsed]=await Promise.all([
          e.sponsor(),e.voucherProvider(),e.disputeResolver(),e.status(),e.rewardAmount(),e.claimDeadline(),e.disputed(),e.voucherReceiptHash(),e.deliveryConfirmedAt(),e.participantDisputeUsed()
        ]);
        edata={address:esc,sponsor,provider,resolver,status:Number(status),reward:pretty(rewardAmount),rewardRaw:rewardAmount,claimDeadline:Number(claimDeadline),disputed,receiptHash,deliveryConfirmedAt:Number(deliveryConfirmedAt),participantDisputeUsed};
      }
      setSnapshot({balance:pretty(balance),operator,issuer,authorizedSponsor,vaults:[...vaults],vault:vdata,attestation:adata,escrow:edata});
      if(activeVault&&!selected)setVaultInput(activeVault);
      const linkedEscrow=Object.entries(rewardMap).find(([k])=>k.toLowerCase()===activeVault.toLowerCase())?.[1];
      if(linkedEscrow && isAddress(linkedEscrow) && !escrowInput) setEscrowInput(linkedEscrow);
      setWalletError('');
    }catch(e){setWalletError(readableError(e));}
  },[account,config,configured,vaultInput,escrowInput,rewardMap]);

  async function send(label,makeTx){
    setBusy(label);setWalletError('');setTxHash('');
    try{
      if(!configured)throw Error('Deployment not configured.');
      if(!window.ethereum)throw Error('MetaMask is required.');
      const bp=new BrowserProvider(window.ethereum);
      if((await bp.getNetwork()).chainId!==CHAIN_ID)throw Error('Switch to Sepolia.');
      const signer=await bp.getSigner();
      if((await signer.getAddress()).toLowerCase()!==account.toLowerCase())throw Error('Wallet account changed. Reconnect.');
      const result=await makeTx(signer);
      let createdVault='';
      if(result?.hash){
        setTxHash(result.hash);setMessage('Transaction submitted. Waiting for confirmation...');
        const receipt=await result.wait(1);
        if(label==='Create challenge'){
          const eventTopic=factory(signer).interface.getEvent('ChallengeCreated').topicHash;
          for(const log of receipt.logs){
            if(log.address.toLowerCase()===config.factory.toLowerCase() && log.topics[0]===eventTopic){
              const parsed=factory(signer).interface.parseLog(log);
              if(parsed?.args?.vault) {createdVault=parsed.args.vault;setVaultInput(createdVault);break;}
            }
          }
        }
      }
      setMessage(`${label} confirmed on Sepolia.`);
      await load(account, createdVault || vaultInput, escrowInput);
    }catch(e){setWalletError(readableError(e));}
    finally{setBusy('');}
  }
  const num=(str)=>{if(!/^\d+(\.\d{1,18})?$/.test(str))throw Error('Use a positive amount with up to 18 decimal places.');const val=parseUnits(str,18);if(val<=0n)throw Error('Amount must be positive.');return val;};
  const doDeposit=()=>send('Deposit',async s=>{
    if(!snapshot?.vault||snapshot.vault.participant.toLowerCase()!==account.toLowerCase())throw Error('This vault belongs to another participant.');
    const a=num(amount),t=token(s),v=vault(snapshot.vault.address,s);
    if((await t.allowance(account,snapshot.vault.address))<a){
      setMessage('Approve your demo token allowance in MetaMask.');
      const approveTx=await t.approve(snapshot.vault.address,a);setTxHash(approveTx.hash);await approveTx.wait(1);
    }
    return v.deposit(a);
  });
  const doWithdraw=()=>send('Withdraw',async s=>{const v=vault(snapshot.vault.address,s);return v.withdraw(await v.withdrawableNow());});
  const doRequest=()=>send('Voucher request',s=>escrow(escrowInput,s).requestVoucher(snapshot.attestation.hash));
  const doCreate=()=>send('Create challenge',async s=>{
    if(!isAddress(participantInput)||participantInput.toLowerCase()===account.toLowerCase())throw Error('Enter a different valid participant wallet.');
    const target=num(goal), minimum=num(contribution);
    const months=Number(durationMonths);
    if(!fastDemo && (!Number.isInteger(months)||months<1||months>MAX_MONTHS))throw Error('Choose 1 to 60 months.');
    const durationSeconds=fastDemo?1200:months*MONTH_SECONDS;
    const periodSeconds=fastDemo?300:MONTH_SECONDS;
    const minDepositPeriods=fastDemo?3:months;
    if(minimum*BigInt(minDepositPeriods)>target)throw Error('Savings target must cover all required monthly contributions.');
    const terms=JSON.stringify({product:'CreditPact',mode:fastDemo?'accelerated-testnet':'standard',participant:participantInput.toLowerCase(),goalWei:target.toString(),contributionWei:minimum.toString(),months:fastDemo?null:months,durationSeconds,periodSeconds,minimumHoldingSeconds:fastDemo?120:0,minDepositPeriods,monthConvention:'30 days',version:3});
    const termsHash=keccak256(toUtf8Bytes(terms));
    // Terms are NOT published automatically; retain their exact serialized content for later verification.
    setMessage(`Save the challenge terms: ${terms}`);
    return factory(s).createChallenge({participant:participantInput,target,durationSeconds,minimumHoldingSeconds:fastDemo?120:0,periodSeconds,minimumPeriodContribution:minimum,minimumDepositPeriods:minDepositPeriods,termsHash});
  });
  const doMint=()=>send('Mint demo tokens',s=>token(s).mint(participantInput,parseUnits('2000',18)));
  const doIssue=()=>send('Issue certificate',s=>registry(s).issueAttestation(vaultInput,keccak256(toUtf8Bytes(credential||`CreditPact completion | ${vaultInput} | ${Date.now()}`))));
  const doReceipt=()=>send('Declare voucher delivery',s=>escrow(escrowInput,s).confirmVoucherDelivery(keccak256(toUtf8Bytes(receipt||`demo receipt | ${escrowInput} | ${Date.now()}`))));
  const panelStyle={padding:'22px',borderRadius:'16px',background:'white',border:'1px solid #e2e9ed',display:'grid',gap:'12px',marginBottom:'16px'};
  const fieldStyle={padding:'11px',borderRadius:'9px',border:'1px solid #cbd5dc',width:'100%',minWidth:0};
  const btnStyle={background:'#087b72',color:'white',border:0,padding:'11px 15px',borderRadius:'8px',fontWeight:650,cursor:'pointer',justifySelf:'start'};
  const Button=({children,onClick,disabled=false})=><button style={{...btnStyle,opacity:disabled||!!busy?0.5:1}} disabled={disabled||!!busy} onClick={onClick}>{children}</button>;
  const Etherscan=({hash})=><a href={`https://sepolia.etherscan.io/tx/${hash}`} target="_blank" rel="noopener noreferrer">View transaction on Sepolia Etherscan</a>;

  return <div style={{maxWidth:'930px',margin:'0 auto'}}>
    <div className="page-heading"><div><div className="eyebrow">PUBLIC ETHEREUM TESTNET</div><h1>Blockchain & MetaMask</h1><p>Real on-chain transactions on Ethereum Sepolia, using demo tokens with no monetary value.</p></div></div>
    <section style={panelStyle}>
      <strong>1. Wallet and network</strong>
      <div>Network: <b>Ethereum Sepolia (11155111)</b> · Status: <b>{network||'Not connected'}</b></div>
      <div>Wallet: <b>{account?short(account):'Not connected'}</b></div>
      <Button onClick={connect}>{account?'Reconnect / change wallet':'Connect MetaMask'}</Button>
      {!configured && <div style={{color:'#9a3d22'}}>Deployment not configured. Deploy the contracts and fill in <code>public/deployment.json</code> before using this page.</div>}
      {account&&configured&&<Button onClick={()=>load()}>Refresh on-chain data</Button>}
    </section>
    {walletError&&<div role="alert" style={{...panelStyle,background:'#fff1ec',color:'#9a2c24',overflowWrap:'anywhere'}}>{walletError}</div>}
    {message&&<div role="status" style={{...panelStyle,background:'#e8faf4'}}>{message}{txHash&&<Etherscan hash={txHash}/>}</div>}
    <section style={panelStyle}>
      <strong>2. My Sepolia savings challenge</strong>
      <p>Data below is read from the public blockchain, not from the simulated Sara dashboard.</p>
      <div>My wallet balance: <b>{snapshot?.balance??'-'} dEUR</b></div>
      <div>My Factory challenges: <b>{snapshot?.vaults?.length??'-'}</b></div>
      <label>Vault contract address<input style={fieldStyle} value={vaultInput} placeholder="0x..." onChange={e=>setVaultInput(e.target.value.trim())}/></label>
      {snapshot?.vault&&<div style={{display:'grid',gap:7}}>
        <div>Participant: <b>{short(snapshot.vault.participant)}</b></div>
        <div>Principal: <b>{snapshot.vault.principal} dEUR</b> / target: <b>{snapshot.vault.target} dEUR</b></div>
        <div>Result: <b>{outcomeNames[snapshot.vault.outcome]}</b> · Qualifying periods: {snapshot.vault.qual}/{snapshot.vault.need}</div>
        <div>Deadline: {new Date(snapshot.vault.deadline*1000).toLocaleString('en-GB')}</div>
        <div>Withdrawable now: <b>{snapshot.vault.withdrawable} dEUR</b></div>
      </div>}
      <label>Deposit amount (dEUR)<input style={fieldStyle} value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal"/></label>
      <Button disabled={!snapshot?.vault||snapshot.vault.outcome!==0||Date.now()>=snapshot.vault.deadline*1000||!account||snapshot.vault.participant.toLowerCase()!==account.toLowerCase()} onClick={doDeposit}>Approve and deposit dEUR</Button>
      <Button disabled={!snapshot?.vault||snapshot.vault.outcome!==0||Date.now()>=snapshot.vault.deadline*1000||snapshot.vault.participant.toLowerCase()!==account?.toLowerCase()} onClick={()=>send('Early exit',s=>vault(vaultInput,s).cancelChallenge())}>Cancel challenge (irreversible)</Button>
      <Button disabled={!snapshot?.vault||Number(snapshot.vault.withdrawable.replaceAll(',',''))<=0||snapshot.vault.participant.toLowerCase()!==account?.toLowerCase()} onClick={doWithdraw}>Withdraw unlocked principal</Button>
      <Button disabled={!snapshot?.vault||snapshot.vault.outcome!==0||Date.now()<snapshot.vault.deadline*1000} onClick={()=>send('Finalize challenge',s=>vault(vaultInput,s).finalize())}>Finalize after deadline</Button>
      <small>Deposits cannot be partially withdrawn while active. Early exit closes the challenge; then principal becomes recoverable. The real contract enforces this.</small>
    </section>
    <section style={panelStyle}>
      <strong>3. Certificate and reward</strong>
      <div>Certificate: <b>{snapshot?.attestation?.exists?(snapshot.attestation.valid?'Valid':'Invalid / revoked'):'Not issued'}</b></div>
      {snapshot?.attestation?.exists&&<div style={{overflowWrap:'anywhere'}}>On-chain credential hash: <code>{snapshot.attestation.hash}</code></div>}
      <label>Reward Escrow address<input style={fieldStyle} placeholder="0x..." value={escrowInput} onChange={e=>setEscrowInput(e.target.value.trim())}/></label>
      {snapshot?.escrow&&<div>Reward: <b>{snapshot.escrow.reward} dEUR</b> · Status: <b>{rewardNames[snapshot.escrow.status]}</b> · Disputed: <b>{snapshot.escrow.disputed?'Yes':'No'}</b></div>}
      <Button disabled={!snapshot?.attestation?.valid||!snapshot?.escrow||snapshot.escrow.disputed||snapshot.escrow.status!==1||snapshot.vault?.participant.toLowerCase()!==account?.toLowerCase()} onClick={doRequest}>Request voucher</Button>
      <Button disabled={!snapshot?.escrow||snapshot.escrow.status!==3||snapshot.vault?.participant.toLowerCase()!==account?.toLowerCase()} onClick={()=>send('Acknowledge voucher receipt',s=>escrow(escrowInput,s).acknowledgeReceipt())}>Confirm voucher received</Button>
      <Button disabled={!snapshot?.escrow||snapshot.escrow.disputed||snapshot.escrow.participantDisputeUsed||![1,2,3].includes(snapshot.escrow.status)||snapshot.vault?.participant.toLowerCase()!==account?.toLowerCase()} onClick={()=>send('Open dispute',s=>escrow(escrowInput,s).openDispute())}>Report a delivery problem</Button>
      {snapshot?.escrow&&<div>Claim deadline: {new Date(snapshot.escrow.claimDeadline*1000).toLocaleString('en-GB')} · Delivery declared: {snapshot.escrow.deliveryConfirmedAt?new Date(snapshot.escrow.deliveryConfirmedAt*1000).toLocaleString('en-GB'):'Not yet'}</div>}
      <Button disabled={!snapshot?.escrow||snapshot.escrow.disputed||snapshot.escrow.status!==3||Date.now()< (snapshot.escrow.deliveryConfirmedAt+ACK_WINDOW_SECONDS)*1000} onClick={()=>send('Settle after acknowledgement period',s=>escrow(escrowInput,s).settleAfterAcknowledgementWindow())}>Settle after seven-day acknowledgement window</Button>
      <div style={{borderTop:'1px solid #e3e8ec',paddingTop:12,display:'grid',gap:8}}><strong>Public certificate verification</strong><label>Credential hash (bytes32)<input style={fieldStyle} placeholder="0x..." value={credentialLookup} onChange={e=>setCredentialLookup(e.target.value.trim())}/></label><Button disabled={!snapshot?.vault||!/^0x[0-9a-fA-F]{64}$/.test(credentialLookup)} onClick={async()=>{try{const valid=await registry(publicReader()).verifyAttestation(vaultInput,credentialLookup);setMessage(valid?'Credential verified on Sepolia.':'Credential not valid for this Vault.');}catch(e){setWalletError(readableError(e));}}}>Verify certificate hash</Button><small>Anyone with the Vault address and the exact credential hash can verify its current status. A random hash is not a portable certificate unless it is retained off-chain.</small></div>
      <small>Voucher fulfilment and dispute resolution require an authorized provider/resolver. Never store actual voucher codes or personal records on-chain.</small>
    </section>
    {account&&snapshot&&<section style={{...panelStyle,borderColor:'#60a5a1'}}>
      <strong>Demo operator controls (only the authorized sponsor / token owner)</strong>
      <small>These are real MetaMask transactions with administrative permissions. Use only your dedicated Sepolia test wallet.</small>
      <label>Participant wallet<input style={fieldStyle} value={participantInput} onChange={e=>setParticipantInput(e.target.value.trim())} placeholder="0x..."/></label>
      <label>New challenge target (dEUR)<input style={fieldStyle} value={goal} onChange={e=>setGoal(e.target.value)}/></label>
      <label style={{display:'flex',gap:10,alignItems:'center'}}><input type="checkbox" checked={fastDemo} onChange={e=>setFastDemo(e.target.checked)}/> Accelerated public-testnet demo (20 minutes, three 5-minute deposit periods and two-minute minimum holding time). This is NOT a real savings product.</label>
      {!fastDemo&&<label>Standard programme duration: {durationMonths} month(s), maximum 60 months<input style={{width:'100%'}} type="range" min="1" max="60" value={durationMonths} onChange={e=>setDurationMonths(Number(e.target.value))}/><small>One accounting month = 30 days in this PoC; precise calendar-month terms require additional contract design.</small></label>}
      <label>Minimum contribution per {fastDemo?'5-minute demo period':'month'} (dEUR)<input style={fieldStyle} value={contribution} onChange={e=>setContribution(e.target.value)}/></label>
      <Button disabled={!isAddress(participantInput)||!snapshot.authorizedSponsor} onClick={doCreate}>Create challenge for participant</Button>
      <Button disabled={!isAddress(participantInput)||account.toLowerCase()!==snapshot.operator?.toLowerCase()} onClick={doMint}>Mint 2,000 test dEUR to participant</Button>
      <label>Credential description (no personal data)<input style={fieldStyle} value={credential} onChange={e=>setCredential(e.target.value)}/></label>
      <Button disabled={!snapshot.vault||snapshot.vault.outcome!==1||!snapshot.issuer} onClick={doIssue}>Issue completion certificate</Button>
      <Button disabled={!snapshot.escrow||snapshot.escrow.status!==0||snapshot.escrow.sponsor.toLowerCase()!==account.toLowerCase()} onClick={()=>send('Fund reward',async s=>{
        const a=snapshot.escrow.rewardRaw,t=token(s);
        if((await t.allowance(account,escrowInput))<a){const approveTx=await t.approve(escrowInput,a);setTxHash(approveTx.hash);await approveTx.wait(1)}
        return escrow(escrowInput,s).fundReward();
      })}>Fund reward escrow</Button>
      <Button disabled={!snapshot.escrow||snapshot.escrow.status!==1||snapshot.vault?.outcome===0} onClick={()=>send('Refund failed or cancelled reward',s=>escrow(escrowInput,s).refundFailedChallenge())}>Refund unearned reward</Button>
      <label>Voucher delivery receipt note (non-personal)<input style={fieldStyle} value={receipt} onChange={e=>setReceipt(e.target.value)}/></label>
      <Button disabled={!snapshot.escrow||snapshot.escrow.disputed||snapshot.escrow.status!==2||snapshot.escrow.provider.toLowerCase()!==account.toLowerCase()} onClick={doReceipt}>Declare voucher delivered (provider only)</Button>
      <Button disabled={!snapshot?.escrow||!snapshot.escrow.disputed||snapshot.escrow.resolver.toLowerCase()!==account.toLowerCase()} onClick={()=>send('Close dispute',s=>escrow(escrowInput,s).closeDispute())}>Close dispute (resolver only)</Button>
      <Button disabled={!snapshot?.escrow||!snapshot.escrow.disputed||snapshot.escrow.status!==3||snapshot.escrow.resolver.toLowerCase()!==account.toLowerCase()} onClick={()=>send('Reject delivery',s=>escrow(escrowInput,s).rejectDelivery())}>Reject delivery; request redelivery (resolver only)</Button>
      <Button disabled={!snapshot?.escrow||snapshot.escrow.disputed||![1,2].includes(snapshot.escrow.status)||Date.now()<=snapshot.escrow.claimDeadline*1000||snapshot.escrow.sponsor.toLowerCase()!==account.toLowerCase()} onClick={()=>send('Reclaim expired reward',s=>escrow(escrowInput,s).reclaimExpiredReward())}>Reclaim after claim deadline (sponsor; REVIEW RIGHTS)</Button>
      <small style={{color:'#9a3d22'}}>Caution: the original escrow allows reclaiming a voucher already requested. Do not use with real rewards or treat this as an approved policy.</small>
      <small>To create the Reward Escrow, use the provided Foundry Sepolia script with an encrypted operator wallet. The deployed address must then be entered above.</small>
    </section>}
    <section style={panelStyle}>
      <strong>What is still simulated?</strong>
      <p>Financial profile verification, document uploads, dossier generation and commercial voucher inventory are not implemented on-chain. The original Overview and challenge catalogue are example screens. Only transactions performed in this Blockchain & MetaMask page affect Sepolia.</p>
      <a href="https://sepolia.etherscan.io" target="_blank" rel="noopener noreferrer">Explore Ethereum Sepolia</a>
    </section>
  </div>;
}
